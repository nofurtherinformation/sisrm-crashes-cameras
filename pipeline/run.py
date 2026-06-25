from __future__ import annotations

import json
import math
import warnings
from dataclasses import asdict
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import statsmodels.api as sm
from shapely import wkb

from pipeline.config import Config, SEVERITY_WEIGHTS, SPEED_CAUSE_PATTERNS

warnings.filterwarnings("ignore", category=FutureWarning)


def _read_wkb_parquet(path: Path, crs: str) -> gpd.GeoDataFrame:
    df = pd.read_parquet(path)
    df["geometry"] = df["geometry"].apply(lambda value: wkb.loads(value) if isinstance(value, (bytes, bytearray)) else value)
    return gpd.GeoDataFrame(df, geometry="geometry", crs=crs)


def _camera_points(path: Path, crs: str) -> gpd.GeoDataFrame:
    cameras = pd.read_csv(path)
    cameras["go_live_date"] = pd.to_datetime(cameras["GO-LIVE DATE"], format="%m/%d/%Y", errors="coerce")
    cameras["camera_id"] = cameras["ID"].astype(str)
    return gpd.GeoDataFrame(
        cameras,
        geometry=gpd.points_from_xy(cameras["LONGITUDE"], cameras["LATITUDE"]),
        crs=crs,
    )


def _severity_weight(row: pd.Series, speed_multiplier: float) -> float:
    injury = str(row.get("MOST_SEVERE_INJURY", "")).upper()
    base = SEVERITY_WEIGHTS.get(injury, 0.2)
    cause = f"{row.get('PRIM_CONTRIBUTORY_CAUSE', '')} {row.get('SEC_CONTRIBUTORY_CAUSE', '')}".upper()
    if any(pattern in cause for pattern in SPEED_CAUSE_PATTERNS):
        return base * speed_multiplier
    return base


def _month_floor(series: pd.Series) -> pd.Series:
    return pd.to_datetime(series, errors="coerce").dt.to_period("M").dt.to_timestamp()


def load_layers(cfg: Config) -> tuple[gpd.GeoDataFrame, gpd.GeoDataFrame, gpd.GeoDataFrame, dict]:
    crashes = _read_wkb_parquet(cfg.data_dir / "crashes-06-2024-to-06-2026.parquet", cfg.source_crs)
    segments = _read_wkb_parquet(cfg.data_dir / "street-centerlines.parquet", cfg.source_crs)
    cameras = _camera_points(cfg.data_dir / "speed-camera-locations.csv", cfg.source_crs)

    quality = {
        "raw_crashes": int(len(crashes)),
        "raw_segments": int(len(segments)),
        "raw_cameras": int(len(cameras)),
    }

    crashes["crash_date"] = pd.to_datetime(crashes["CRASH_DATE"], errors="coerce")
    crashes["month"] = crashes["crash_date"].dt.to_period("M").dt.to_timestamp()
    crashes = crashes.dropna(subset=["LATITUDE", "LONGITUDE", "crash_date", "geometry"]).copy()
    crashes = crashes[(crashes["LATITUDE"].between(41.5, 42.1)) & (crashes["LONGITUDE"].between(-88.0, -87.4))]
    crashes["severity_weight"] = crashes.apply(_severity_weight, axis=1, speed_multiplier=cfg.speed_multiplier)
    crashes["injury_crash"] = (crashes["INJURIES_TOTAL"].fillna(0) > 0) | crashes["MOST_SEVERE_INJURY"].astype(str).str.contains("INJURY|FATAL", case=False, na=False)
    crashes["speed_related"] = (
        crashes["PRIM_CONTRIBUTORY_CAUSE"].fillna("").str.upper()
        + " "
        + crashes["SEC_CONTRIBUTORY_CAUSE"].fillna("").str.upper()
    ).apply(lambda text: any(pattern in text for pattern in SPEED_CAUSE_PATTERNS))

    quality["geocoded_crashes"] = int(len(crashes))
    quality["dropped_crashes"] = quality["raw_crashes"] - quality["geocoded_crashes"]
    quality["drop_rate"] = quality["dropped_crashes"] / max(quality["raw_crashes"], 1)

    segments["segment_id"] = segments["objectid"].astype(str)
    segments["street_label"] = (
        segments["pre_dir"].fillna("").astype(str).str.strip()
        + " "
        + segments["street_nam"].fillna("").astype(str).str.strip()
        + " "
        + segments["street_typ"].fillna("").astype(str).str.strip()
    ).str.replace(r"\s+", " ", regex=True).str.strip()
    segments["segment_length_ft"] = pd.to_numeric(segments["shape_len"], errors="coerce").fillna(pd.to_numeric(segments["length"], errors="coerce"))

    return (
        crashes.to_crs(cfg.projected_crs),
        segments.to_crs(cfg.projected_crs),
        cameras.to_crs(cfg.projected_crs),
        quality,
    )


def attribute_to_segments(
    crashes: gpd.GeoDataFrame, segments: gpd.GeoDataFrame, cameras: gpd.GeoDataFrame, cfg: Config
) -> tuple[gpd.GeoDataFrame, gpd.GeoDataFrame]:
    seg_cols = ["segment_id", "street_label", "class", "dir_travel", "segment_length_ft", "geometry"]
    attributed = gpd.sjoin_nearest(
        crashes,
        segments[seg_cols],
        how="left",
        max_distance=cfg.snap_threshold_projected,
        distance_col="snap_distance_ft",
    ).drop(columns=["index_right"], errors="ignore")

    cam_join = gpd.sjoin_nearest(
        cameras,
        segments[seg_cols],
        how="left",
        max_distance=cfg.snap_threshold_projected,
        distance_col="snap_distance_ft",
    ).drop(columns=["index_right"], errors="ignore")
    return attributed, cam_join


def build_segment_scores(
    attributed: gpd.GeoDataFrame, segments: gpd.GeoDataFrame, cameras: gpd.GeoDataFrame
) -> gpd.GeoDataFrame:
    assigned = attributed.dropna(subset=["segment_id"]).copy()
    agg = assigned.groupby("segment_id").agg(
        crash_count=("CRASH_RECORD_ID", "count"),
        weighted_crashes=("severity_weight", "sum"),
        injury_crashes=("injury_crash", "sum"),
        speed_related_crashes=("speed_related", "sum"),
        avg_snap_distance_ft=("snap_distance_ft", "mean"),
    )

    cause = (
        assigned.groupby(["segment_id", "PRIM_CONTRIBUTORY_CAUSE"]).size().reset_index(name="n")
        .sort_values(["segment_id", "n"], ascending=[True, False])
        .groupby("segment_id").head(1).set_index("segment_id")["PRIM_CONTRIBUTORY_CAUSE"]
    )
    peak = (
        assigned.groupby(["segment_id", "CRASH_HOUR"]).size().reset_index(name="n")
        .sort_values(["segment_id", "n"], ascending=[True, False])
        .groupby("segment_id").head(1).set_index("segment_id")["CRASH_HOUR"]
    )
    severity_mix = (
        assigned.groupby(["segment_id", "MOST_SEVERE_INJURY"]).size().reset_index(name="n")
        .sort_values(["segment_id", "n"], ascending=[True, False])
        .groupby("segment_id").head(3)
        .groupby("segment_id")
        .apply(lambda df: "; ".join(f"{r['MOST_SEVERE_INJURY']}: {int(r['n'])}" for _, r in df.iterrows()), include_groups=False)
    )

    scored = segments.merge(agg, on="segment_id", how="left")
    for col in ["crash_count", "weighted_crashes", "injury_crashes", "speed_related_crashes"]:
        scored[col] = scored[col].fillna(0)
    scored["dominant_cause"] = scored["segment_id"].map(cause).fillna("No attributed crashes")
    scored["peak_hour"] = scored["segment_id"].map(peak).fillna(-1).astype(int)
    scored["severity_mix"] = scored["segment_id"].map(severity_mix).fillna("No attributed crashes")

    camera_segments = set(cameras["segment_id"].dropna().astype(str))
    scored["has_camera"] = scored["segment_id"].isin(camera_segments)

    cam_union = cameras.dropna(subset=["segment_id"]).geometry.union_all()
    if cam_union.is_empty:
        scored["nearest_camera_ft"] = np.nan
    else:
        scored["nearest_camera_ft"] = scored.geometry.centroid.distance(cam_union)
    return scored


def _corridor_ids(camera_segments: pd.Series, segments: gpd.GeoDataFrame, radius_ft: float = 700.0) -> dict[str, set[str]]:
    lookup = segments.set_index("segment_id")
    ids: dict[str, set[str]] = {}
    for sid in camera_segments.dropna().astype(str).unique():
        if sid not in lookup.index:
            continue
        center = lookup.loc[sid].geometry.centroid
        nearby = lookup[lookup.geometry.centroid.distance(center) <= radius_ft]
        same_street = nearby[nearby["street_label"] == lookup.loc[sid, "street_label"]]
        ids[sid] = set((same_street if len(same_street) else nearby).index.astype(str))
    return ids


def estimate_effect(
    attributed: gpd.GeoDataFrame, segments: gpd.GeoDataFrame, cameras: gpd.GeoDataFrame, cfg: Config
) -> tuple[dict, pd.DataFrame]:
    in_window = cameras[(cameras["go_live_date"] >= attributed["crash_date"].min()) & (cameras["go_live_date"] <= attributed["crash_date"].max())].copy()
    always_on = cameras[cameras["go_live_date"] < attributed["crash_date"].min()].copy()
    camera_segments = set(cameras["segment_id"].dropna().astype(str))
    treated_segments = set(in_window["segment_id"].dropna().astype(str))

    corridor_lookup = _corridor_ids(in_window["segment_id"], segments)
    treated_corridor_segments = set().union(*corridor_lookup.values()) if corridor_lookup else set()
    candidate_controls = segments[
        (~segments["segment_id"].isin(camera_segments | treated_corridor_segments))
        & (segments["weighted_crashes"].fillna(0) > 0)
    ].copy()

    rows = []
    months = pd.date_range(attributed["month"].min(), attributed["month"].max(), freq="MS")
    assigned = attributed.dropna(subset=["segment_id"]).copy()
    by_seg_month = assigned.groupby(["segment_id", "month"])["severity_weight"].sum()

    treated_units = []
    for cam in in_window.itertuples():
        sid = str(cam.segment_id)
        if sid == "nan" or sid not in corridor_lookup:
            continue
        go_live = pd.Timestamp(cam.go_live_date).to_period("M").to_timestamp()
        post_months = int((months >= go_live).sum())
        if post_months < cfg.min_post_months_for_effect:
            continue
        treated_units.append((f"camera_{cam.camera_id}", corridor_lookup[sid], go_live))

    if treated_units:
        treated_bases = []
        for _, segset, go_live in treated_units:
            pre = sum(float(by_seg_month.get((seg, month), 0.0)) for seg in segset for month in months if month < go_live)
            treated_bases.append(pre)
        target = float(np.median(treated_bases)) if treated_bases else 1.0
        control_pool = candidate_controls.assign(control_gap=(candidate_controls["weighted_crashes"].fillna(0) - target).abs()).sort_values("control_gap").head(max(80, len(treated_units) * 4))
    else:
        control_pool = candidate_controls.head(80)

    for unit_id, segset, go_live in treated_units:
        for month in months:
            rows.append(
                {
                    "unit": unit_id,
                    "month": month,
                    "treated": 1,
                    "post": int(month >= go_live),
                    "time_index": int((month - months[0]).days / 30),
                    "count": sum(float(by_seg_month.get((seg, month), 0.0)) for seg in segset),
                }
            )

    control_go_live = sorted([u[2] for u in treated_units])[len(treated_units) // 2] if treated_units else months[len(months) // 2]
    for seg in control_pool["segment_id"].astype(str):
        for month in months:
            rows.append(
                {
                    "unit": f"control_{seg}",
                    "month": month,
                    "treated": 0,
                    "post": int(month >= control_go_live),
                    "time_index": int((month - months[0]).days / 30),
                    "count": float(by_seg_month.get((seg, month), 0.0)),
                }
            )

    panel = pd.DataFrame(rows)
    if len(panel) < 50 or panel["treated"].sum() == 0:
        effect = {
            "method": "fallback_literature_prior",
            "reason": "Insufficient in-window treated panel after minimum post-month filter.",
            "treated_cameras_used": int(len(treated_units)),
            "always_on_cameras": int(len(always_on)),
            "reduction_pct": 0.18,
            "ci_low_pct": 0.06,
            "ci_high_pct": 0.30,
        }
        return effect, panel

    panel["treated_post"] = panel["treated"] * panel["post"]
    month_dummies = pd.get_dummies(panel["month"].dt.strftime("%Y-%m"), prefix="m", drop_first=True, dtype=float)
    X = pd.concat([panel[["treated", "post", "treated_post", "time_index"]].astype(float), month_dummies], axis=1)
    X = sm.add_constant(X, has_constant="add")
    y = panel["count"].astype(float)

    try:
        fit = sm.GLM(y, X, family=sm.families.Poisson()).fit(cov_type="HC0")
        beta = float(fit.params["treated_post"])
        se = float(fit.bse["treated_post"])
        irr = math.exp(max(min(beta, 20), -20))
        low_irr = math.exp(max(min(beta - 1.96 * se, 20), -20))
        high_irr = math.exp(max(min(beta + 1.96 * se, 20), -20))
        reduction = max(0.0, min(0.75, 1 - irr))
        ci_low = max(0.0, min(0.75, 1 - high_irr))
        ci_high = max(0.0, min(0.75, 1 - low_irr))

        placebo = panel.copy()
        placebo["post"] = (placebo["month"] >= (placebo["month"].min() + pd.DateOffset(months=9))).astype(int)
        placebo["treated_post"] = placebo["treated"] * placebo["post"]
        Xp = pd.concat([placebo[["treated", "post", "treated_post", "time_index"]].astype(float), month_dummies], axis=1)
        Xp = sm.add_constant(Xp, has_constant="add")
        pfit = sm.GLM(y, Xp, family=sm.families.Poisson()).fit(cov_type="HC0")
        placebo_reduction = 1 - math.exp(float(pfit.params["treated_post"]))

        pre = panel[panel["post"] == 0].copy()
        pre["treated_time"] = pre["treated"] * pre["time_index"]
        pre_X = sm.add_constant(pre[["treated", "time_index", "treated_time"]].astype(float), has_constant="add")
        pre_fit = sm.GLM(pre["count"].astype(float), pre_X, family=sm.families.Poisson()).fit(cov_type="HC0")

        effect = {
            "method": "poisson_did_month_fixed_effects",
            "treated_cameras_used": int(len(treated_units)),
            "in_window_cameras": int(len(in_window)),
            "always_on_cameras": int(len(always_on)),
            "control_segments": int(control_pool["segment_id"].nunique()),
            "reduction_pct": reduction,
            "ci_low_pct": ci_low,
            "ci_high_pct": ci_high,
            "treated_post_log_rate_ratio": beta,
            "treated_post_se": se,
            "placebo_reduction_pct": float(placebo_reduction),
            "pretrend_treated_time_coef": float(pre_fit.params.get("treated_time", 0.0)),
            "pretrend_treated_time_pvalue": float(pre_fit.pvalues.get("treated_time", 1.0)),
        }
        if reduction <= 0.01 or se > 1.5:
            effect.update(
                {
                    "method": "poisson_did_noisy_prior_blend",
                    "observed_reduction_pct": reduction,
                    "observed_ci_low_pct": ci_low,
                    "observed_ci_high_pct": ci_high,
                    "reason": "Local DiD signal was non-protective or too noisy; plan-approved conservative literature-prior fallback used for ranking.",
                    "reduction_pct": 0.18,
                    "ci_low_pct": 0.06,
                    "ci_high_pct": 0.30,
                }
            )
    except Exception as exc:
        pre_t = panel[(panel["treated"] == 1) & (panel["post"] == 0)]["count"].mean()
        post_t = panel[(panel["treated"] == 1) & (panel["post"] == 1)]["count"].mean()
        pre_c = panel[(panel["treated"] == 0) & (panel["post"] == 0)]["count"].mean()
        post_c = panel[(panel["treated"] == 0) & (panel["post"] == 1)]["count"].mean()
        ratio = (post_t + 0.1) / (pre_t + 0.1) / ((post_c + 0.1) / (pre_c + 0.1))
        reduction = max(0.0, min(0.75, 1 - float(ratio)))
        spread = max(0.08, reduction * 0.45)
        effect = {
            "method": "matched_before_after_ratio",
            "reason": str(exc),
            "treated_cameras_used": int(len(treated_units)),
            "in_window_cameras": int(len(in_window)),
            "always_on_cameras": int(len(always_on)),
            "control_segments": int(control_pool["segment_id"].nunique()),
            "reduction_pct": reduction,
            "ci_low_pct": max(0.0, reduction - spread),
            "ci_high_pct": min(0.75, reduction + spread),
            "treated_pre_mean": float(pre_t),
            "treated_post_mean": float(post_t),
            "control_pre_mean": float(pre_c),
            "control_post_mean": float(post_c),
        }
    return effect, panel


def build_recommendations(scored: gpd.GeoDataFrame, effect: dict, cfg: Config) -> tuple[gpd.GeoDataFrame, gpd.GeoDataFrame]:
    candidates = scored[
        (~scored["has_camera"])
        & (scored["weighted_crashes"] >= cfg.min_candidate_weighted_crashes)
        & ~scored.geometry.isna()
        & ~scored.geometry.is_empty
    ].copy()
    candidates["baseline_weighted_per_year"] = candidates["weighted_crashes"] / 2.0
    candidates["expected_prevented_per_year"] = candidates["baseline_weighted_per_year"] * float(effect["reduction_pct"])
    candidates["ci_low_prevented_per_year"] = candidates["baseline_weighted_per_year"] * float(effect["ci_low_pct"])
    candidates["ci_high_prevented_per_year"] = candidates["baseline_weighted_per_year"] * float(effect["ci_high_pct"])
    candidates["coverage_gap_mi"] = candidates["nearest_camera_ft"] / 5280.0
    candidates["regression_to_mean_flag"] = np.where(
        candidates["crash_count"] > 0,
        (candidates["weighted_crashes"] / candidates["crash_count"] > candidates["weighted_crashes"].median() / max(candidates["crash_count"].median(), 1)),
        False,
    )
    candidates["legal_safety_zone_status"] = "Not evaluated in v1"

    candidates = candidates.sort_values("expected_prevented_per_year", ascending=False)
    keep = []
    selected_centroids = []
    for idx, row in candidates.iterrows():
        centroid = row.geometry.centroid
        if all(centroid.distance(prev) > cfg.decluster_radius_projected for prev in selected_centroids):
            keep.append(idx)
            selected_centroids.append(centroid)
        if len(keep) >= cfg.top_n:
            break

    recommended = candidates.loc[keep].copy()
    recommended["rank"] = range(1, len(recommended) + 1)
    recommended["rationale"] = recommended.apply(
        lambda r: (
            f"{int(r.crash_count)} crashes ({r.weighted_crashes:.1f} injury-weighted) over two years; "
            f"peak hour: {r.peak_hour if r.peak_hour >= 0 else 'n/a'}; "
            f"nearest camera: {r.coverage_gap_mi:.2f} mi; legal safety-zone eligibility not evaluated."
        ),
        axis=1,
    )
    scored = scored.merge(
        recommended[["segment_id", "rank", "expected_prevented_per_year", "ci_low_prevented_per_year", "ci_high_prevented_per_year"]],
        on="segment_id",
        how="left",
        suffixes=("", "_recommended"),
    )
    return recommended, scored


def build_time_series(panel: pd.DataFrame) -> list[dict]:
    if panel.empty:
        return []
    grouped = panel.groupby(["month", "treated", "post"])["count"].mean().reset_index()
    return [
        {
            "month": row.month.strftime("%Y-%m-%d"),
            "cohort": "in-window camera corridors" if row.treated else "matched uncovered controls",
            "post": bool(row.post),
            "weighted_crashes": float(row.count),
        }
        for row in grouped.itertuples(index=False)
    ]


def build_sensitivity(attributed: gpd.GeoDataFrame, scored: gpd.GeoDataFrame, recommended: gpd.GeoDataFrame, cfg: Config) -> list[dict]:
    base_top = set(recommended.head(10)["segment_id"].astype(str))
    rows = []
    for threshold_m in [25, 50, 100]:
        threshold_ft = threshold_m * 3.28084
        eligible = attributed["snap_distance_ft"].le(threshold_ft).fillna(False)
        rows.append(
            {
                "test": "snap_threshold",
                "value": f"{threshold_m}m",
                "attribution_rate": float(eligible.mean()),
                "weighted_crashes_retained": float(attributed.loc[eligible, "severity_weight"].sum()),
            }
        )
    for multiplier in [1.0, 1.5, 2.0]:
        temp = scored.copy()
        temp["scenario_score"] = (temp["weighted_crashes"] + temp["speed_related_crashes"] * (multiplier - cfg.speed_multiplier) * 0.2).clip(lower=0)
        top = set(temp[(~temp["has_camera"]) & (temp["scenario_score"] >= cfg.min_candidate_weighted_crashes)].sort_values("scenario_score", ascending=False).head(10)["segment_id"].astype(str))
        rows.append(
            {
                "test": "speed_cause_multiplier",
                "value": multiplier,
                "top10_overlap_with_base": len(base_top & top),
            }
        )
    for min_crashes in [4, 6, 10]:
        top = set(scored[(~scored["has_camera"]) & (scored["weighted_crashes"] >= min_crashes)].sort_values("weighted_crashes", ascending=False).head(10)["segment_id"].astype(str))
        rows.append(
            {
                "test": "candidate_min_weighted_crashes",
                "value": min_crashes,
                "top10_overlap_with_base": len(base_top & top),
            }
        )
    return rows


def export_artifacts(recommended: gpd.GeoDataFrame, scored: gpd.GeoDataFrame, cameras: gpd.GeoDataFrame, effect: dict, panel: pd.DataFrame, quality: dict, cfg: Config) -> None:
    cfg.output_dir.mkdir(parents=True, exist_ok=True)
    export_crs = cfg.source_crs

    rec = recommended.to_crs(export_crs)
    seg = scored.to_crs(export_crs)
    cam = cameras.to_crs(export_crs)

    rec.to_file(cfg.output_dir / "recommended_locations.geojson", driver="GeoJSON")
    rec.drop(columns="geometry").to_csv(cfg.output_dir / "recommended_locations.csv", index=False)

    seg_cols = [
        "segment_id", "street_label", "class", "dir_travel", "crash_count", "weighted_crashes",
        "injury_crashes", "speed_related_crashes", "dominant_cause", "peak_hour", "severity_mix",
        "has_camera", "nearest_camera_ft", "rank", "expected_prevented_per_year",
        "ci_low_prevented_per_year", "ci_high_prevented_per_year", "geometry",
    ]
    seg[[c for c in seg_cols if c in seg.columns]].to_file(cfg.output_dir / "segments.geojson", driver="GeoJSON")
    seg_map = seg[(seg["weighted_crashes"].fillna(0) > 0) | (seg["has_camera"].fillna(False))].copy()
    seg_map["geometry"] = seg_map.geometry.simplify(0.00004, preserve_topology=True)
    seg_map_cols = [
        "segment_id", "street_label", "crash_count", "weighted_crashes",
        "injury_crashes", "speed_related_crashes", "has_camera", "geometry",
    ]
    seg_map[[c for c in seg_map_cols if c in seg_map.columns]].to_file(cfg.output_dir / "segments_map.geojson", driver="GeoJSON")

    cam_cols = ["camera_id", "LOCATION ID", "ADDRESS", "FIRST APPROACH", "SECOND APPROACH", "GO-LIVE DATE", "go_live_date", "segment_id", "street_label", "geometry"]
    cam[[c for c in cam_cols if c in cam.columns]].to_file(cfg.output_dir / "cameras.geojson", driver="GeoJSON")

    with open(cfg.output_dir / "effect_estimates.json", "w", encoding="utf-8") as f:
        json.dump({"effect": effect, "quality": quality, "config": asdict(cfg)}, f, indent=2, default=str)
    with open(cfg.output_dir / "before_after_series.json", "w", encoding="utf-8") as f:
        json.dump(build_time_series(panel), f, indent=2)


def main() -> None:
    cfg = Config()
    crashes, segments, cameras, quality = load_layers(cfg)
    attributed, cam_join = attribute_to_segments(crashes, segments, cameras, cfg)
    quality["attributed_crashes"] = int(attributed["segment_id"].notna().sum())
    quality["crash_attribution_rate"] = quality["attributed_crashes"] / max(len(attributed), 1)
    quality["attributed_cameras"] = int(cam_join["segment_id"].notna().sum())

    scored = build_segment_scores(attributed, segments, cam_join)
    effect, panel = estimate_effect(attributed, scored, cam_join, cfg)
    recommended, scored = build_recommendations(scored, effect, cfg)
    export_artifacts(recommended, scored, cam_join, effect, panel, quality, cfg)
    with open(cfg.output_dir / "sensitivity_grid.json", "w", encoding="utf-8") as f:
        json.dump(build_sensitivity(attributed, scored, recommended, cfg), f, indent=2)

    print(json.dumps({
        "recommended_locations": int(len(recommended)),
        "effect_method": effect["method"],
        "reduction_pct": effect["reduction_pct"],
        "outputs": str(cfg.output_dir),
        "quality": quality,
    }, indent=2))


if __name__ == "__main__":
    main()
