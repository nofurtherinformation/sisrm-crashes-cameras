import "maplibre-gl/dist/maplibre-gl.css";
import "./styles.css";

import * as d3 from "d3";
import maplibregl from "maplibre-gl";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import scrollama from "scrollama";

const fmt = d3.format(".1f");
const pct = d3.format(".0%");
const comma = d3.format(",");
const outputUrl = (fileName) => `${import.meta.env.BASE_URL}outputs/${fileName}`;

const BASE_STYLE = {
  version: 8,
  glyphs: "https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf",
  sources: {
    osm: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "OpenStreetMap",
    },
  },
  layers: [
    { id: "paper", type: "background", paint: { "background-color": "#F4F2ED" } },
    { id: "osm", type: "raster", source: "osm", paint: { "raster-opacity": 0.24, "raster-saturation": -1 } },
  ],
};

const STORY_STEPS = [
  {
    mode: "recommendations",
    eyebrow: "01 Recommended Locations",
    title: "Start with uncovered corridors carrying the heaviest injury burden.",
    copy: "Red segments are de-clustered recommendations. Current camera pins show the coverage gaps the ranking is trying to fill.",
    center: [-87.68, 41.84],
    zoom: 10.4,
  },
  {
    mode: "segments",
    eyebrow: "02 Risk Surface",
    title: "Risk is injury-weighted, not just crash volume.",
    copy: "Fatal and serious injuries count more, and speed-related contributing causes receive an added weight before ranking.",
    center: [-87.68, 41.84],
    zoom: 9.85,
  },
  {
    mode: "examples",
    eyebrow: "03 Example Areas",
    title: "The ranking picks up both expressway edges and busy neighborhood arterials.",
    copy: "Example callouts show the mix of high-burden contexts behind the list: airport access, South Side arterials, and lakefront corridors.",
    center: [-87.71, 41.82],
    zoom: 10.6,
  },
  {
    mode: "cameras",
    eyebrow: "04 Natural Experiment",
    title: "In-window camera go-lives estimate the local effect.",
    copy: "Cameras that began operating during the crash window anchor the before/after comparison against matched uncovered controls.",
    center: [-87.69, 41.85],
    zoom: 10.15,
  },
];

const EXAMPLE_AREAS = {
  type: "FeatureCollection",
  features: [
    { type: "Feature", properties: { label: "O'Hare access", focus: "Airport access burden" }, geometry: { type: "Point", coordinates: [-87.908, 41.977] } },
    { type: "Feature", properties: { label: "87th St", focus: "South Side arterial burden" }, geometry: { type: "Point", coordinates: [-87.63, 41.736] } },
    { type: "Feature", properties: { label: "Lake Shore Dr", focus: "Lakefront corridor burden" }, geometry: { type: "Point", coordinates: [-87.581, 41.792] } },
  ],
};

function App() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [activeMode, setActiveMode] = useState("recommendations");
  const [topN, setTopN] = useState(10);
  const [showAllRoads, setShowAllRoads] = useState(false);
  const [selectedSiteId, setSelectedSiteId] = useState(null);

  useEffect(() => {
    Promise.all([
      fetch(outputUrl("recommended_locations.geojson")).then(assertJson),
      fetch(outputUrl("segments_map.geojson")).then(assertJson),
      fetch(outputUrl("cameras.geojson")).then(assertJson),
      fetch(outputUrl("effect_estimates.json")).then(assertJson),
      fetch(outputUrl("before_after_series.json")).then(assertJson),
      fetch(outputUrl("sensitivity_grid.json")).then(assertJson),
    ])
      .then(([recommended, segments, cameras, effect, series, sensitivity]) => {
        setData({ recommended, segments, cameras, effect, series, sensitivity });
        setSelectedSiteId(recommended.features[0]?.properties.segment_id ?? null);
      })
      .catch((err) => setError(err.message));
  }, []);

  if (error) {
    return (
      <main className="intro">
        <h1>Unable to load analysis</h1>
        <p>{error}</p>
      </main>
    );
  }

  if (!data) {
    return (
      <main className="intro">
        <div className="kicker">Loading analysis</div>
        <h1>Building the map</h1>
      </main>
    );
  }

  const { recommended, segments, cameras, effect, series, sensitivity } = data;
  const recommendedFeatures = recommended.features.slice(0, topN);
  const selectedFeature = recommended.features.find((feature) => feature.properties.segment_id === selectedSiteId) ?? recommendedFeatures[0] ?? null;
  const updateTopN = (value) => {
    const nextFeatures = recommended.features.slice(0, value);
    setTopN(value);
    if (!nextFeatures.some((feature) => feature.properties.segment_id === selectedSiteId)) {
      setSelectedSiteId(nextFeatures[0]?.properties.segment_id ?? null);
    }
  };

  return (
    <main>
      <Intro recommended={recommended} effect={effect} />
      <Story recommended={recommended} segments={segments} cameras={cameras} activeMode={activeMode} setActiveMode={setActiveMode} />
      <EffectSection effect={effect} series={series} />
      <RecommendationSection
        recommended={recommended}
        cameras={cameras}
        topN={topN}
        setTopN={updateTopN}
        segments={segments}
        showAllRoads={showAllRoads}
        setShowAllRoads={setShowAllRoads}
        recommendedFeatures={recommendedFeatures}
        selectedSiteId={selectedSiteId}
        selectedFeature={selectedFeature}
        setSelectedSiteId={setSelectedSiteId}
      />
      <Methodology effect={effect} sensitivity={sensitivity} />
    </main>
  );
}

function assertJson(response) {
  if (!response.ok) throw new Error(`${response.url} returned ${response.status}`);
  return response.json();
}

function Intro({ recommended, effect }) {
  return (
    <section className="intro">
      <div className="kicker">Chicago, crashes from Jun 25 2024 to Jun 24 2026</div>
      <h1>Where speed cameras should go next</h1>
      <p>
        A ranked, corridor-level shortlist estimates injury-weighted crashes prevented per year by applying the measured local camera effect
        to uncovered street segments.
      </p>
      <div className="hero-stats">
        <Stat value={recommended.features.length} label="recommended corridors" />
        <Stat value={pct(effect.effect.reduction_pct)} label="estimated reduction" />
        <Stat value={comma(effect.quality.geocoded_crashes)} label="geocoded crashes" />
      </div>
    </section>
  );
}

function Stat({ value, label }) {
  return (
    <div>
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function Story({ recommended, segments, cameras, activeMode, setActiveMode }) {
  useEffect(() => {
    const scroller = scrollama();
    scroller.setup({ step: ".step", offset: 0.58 }).onStepEnter(({ element }) => setActiveMode(element.dataset.mode));

    const fallback = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (visible) setActiveMode(visible.target.dataset.mode);
      },
      { rootMargin: "-35% 0px -40% 0px", threshold: [0.2, 0.5, 0.8] }
    );
    document.querySelectorAll(".step").forEach((step) => fallback.observe(step));
    window.addEventListener("resize", scroller.resize);
    return () => {
      scroller.destroy();
      fallback.disconnect();
      window.removeEventListener("resize", scroller.resize);
    };
  }, [setActiveMode]);

  return (
    <section className="story">
      <StoryMap recommended={recommended} segments={segments} cameras={cameras} activeMode={activeMode} />
      <aside className="rail">
        {STORY_STEPS.map((step) => (
          <article key={step.mode} className={`step ${activeMode === step.mode ? "is-active" : ""}`} data-mode={step.mode}>
            <div className="eyebrow">{step.eyebrow}</div>
            <h2>{step.title}</h2>
            <p>{step.copy}</p>
          </article>
        ))}
      </aside>
    </section>
  );
}

function StoryMap({ recommended, segments, cameras, activeMode }) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const readyRef = useRef(false);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return undefined;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: BASE_STYLE,
      center: [-87.67, 41.84],
      zoom: 10.2,
      attributionControl: false,
      interactive: false,
    });
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
    mapRef.current = map;

    map.on("load", () => {
      addAnalysisLayers(map, { recommended, segments, cameras });
      readyRef.current = true;
      setStoryMode(map, activeMode);
    });

    return () => map.remove();
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    setStoryMode(map, activeMode);
  }, [activeMode]);

  return (
    <div className="story-map-shell">
      <div id="story-map" ref={containerRef} />
      <MapLegend compact={false} />
    </div>
  );
}

function addAnalysisLayers(map, { recommended, segments, cameras }) {
  map.addSource("segments", { type: "geojson", data: segments });
  map.addSource("recommended", { type: "geojson", data: recommended });
  map.addSource("cameras", { type: "geojson", data: cameras });
  map.addSource("example-areas", { type: "geojson", data: EXAMPLE_AREAS });

  map.addLayer({
    id: "segment-risk",
    type: "line",
    source: "segments",
    paint: {
      "line-color": ["interpolate", ["linear"], ["coalesce", ["get", "weighted_crashes"], 0], 0, "#D8D5CD", 8, "#F2C14E", 28, "#E2231A"],
      "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.45, 13, 3.2],
      "line-opacity": 0.38,
    },
  });
  map.addLayer({
    id: "recommended-line",
    type: "line",
    source: "recommended",
    paint: {
      "line-color": "#E2231A",
      "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3, 13, 8],
      "line-opacity": 0.96,
    },
  });
  map.addLayer({
    id: "camera-pins",
    type: "circle",
    source: "cameras",
    paint: {
      "circle-color": "#111111",
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 2.5, 13, 5],
      "circle-stroke-color": "#F4F2ED",
      "circle-stroke-width": 1,
    },
  });
  map.addLayer({
    id: "example-rings",
    type: "circle",
    source: "example-areas",
    paint: {
      "circle-color": "#F4F2ED",
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 10, 13, 20],
      "circle-stroke-color": "#111111",
      "circle-stroke-width": 2,
      "circle-opacity": 0,
      "circle-stroke-opacity": 0,
    },
  });
  map.addLayer({
    id: "example-labels",
    type: "symbol",
    source: "example-areas",
    layout: {
      "text-field": ["get", "label"],
      "text-font": ["Open Sans Bold"],
      "text-size": 13,
      "text-offset": [0, 1.55],
      "text-anchor": "top",
      "text-allow-overlap": false,
    },
    paint: {
      "text-color": "#111111",
      "text-halo-color": "#F4F2ED",
      "text-halo-width": 2,
      "text-opacity": 0,
    },
  });
}

function setStoryMode(map, mode) {
  if (!map.getLayer("segment-risk")) return;
  const step = STORY_STEPS.find((item) => item.mode === mode) || STORY_STEPS[0];
  map.setPaintProperty("segment-risk", "line-opacity", mode === "segments" ? 0.86 : 0.26);
  map.setPaintProperty("recommended-line", "line-opacity", mode === "cameras" ? 0.28 : 0.98);
  map.setPaintProperty("camera-pins", "circle-color", mode === "cameras" ? "#E2231A" : "#111111");
  map.setPaintProperty("camera-pins", "circle-radius", mode === "cameras" ? 5.8 : 3.2);
  map.setPaintProperty("example-rings", "circle-opacity", mode === "examples" ? 0.86 : 0);
  map.setPaintProperty("example-rings", "circle-stroke-opacity", mode === "examples" ? 1 : 0);
  map.setPaintProperty("example-labels", "text-opacity", mode === "examples" ? 1 : 0);
  map.easeTo({ center: step.center, zoom: step.zoom, duration: 700 });
}

function MapLegend({ compact }) {
  return (
    <div className={`map-legend ${compact ? "is-compact" : ""}`}>
      <div className="legend-title">Legend</div>
      <div className="legend-ramp" aria-hidden="true" />
      <div className="legend-scale">
        <span>lower risk</span>
        <span>higher risk</span>
      </div>
      <div className="legend-item">
        <span className="legend-line" />
        <span>recommended segment</span>
      </div>
      <div className="legend-item">
        <span className="legend-dot" />
        <span>current camera</span>
      </div>
      {!compact && (
        <div className="legend-item">
          <span className="legend-ring" />
          <span>example area</span>
        </div>
      )}
    </div>
  );
}

function EffectSection({ effect, series }) {
  return (
    <section className="analysis">
      <div className="section-rule" />
      <div className="analysis-grid">
        <div>
          <h2>Measured effect</h2>
          <LineChart series={series} />
        </div>
        <div className="method-card">
          <h3>Estimate</h3>
          <p>
            The selected effect is a {pct(effect.effect.reduction_pct)} reduction in injury-weighted crashes, with a{" "}
            {pct(effect.effect.ci_low_pct)} to {pct(effect.effect.ci_high_pct)} interval.
          </p>
          <Diagnostics effect={effect} />
        </div>
      </div>
    </section>
  );
}

function Diagnostics({ effect }) {
  const rows = [
    ["method", effect.effect.method],
    ["treated cameras", effect.effect.treated_cameras_used ?? effect.effect.in_window_cameras],
    ["controls", effect.effect.control_segments ?? "n/a"],
    ["placebo", effect.effect.placebo_reduction_pct === undefined ? "n/a" : pct(effect.effect.placebo_reduction_pct)],
    ["pre-trend p", effect.effect.pretrend_treated_time_pvalue === undefined ? "n/a" : fmt(effect.effect.pretrend_treated_time_pvalue)],
  ];
  return (
    <dl>
      {rows.map(([key, value]) => (
        <React.Fragment key={key}>
          <dt>{key}</dt>
          <dd>{value}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

function LineChart({ series }) {
  const ref = useRef(null);
  useEffect(() => {
    drawChart(ref.current, series);
    const redraw = () => drawChart(ref.current, series);
    window.addEventListener("resize", redraw);
    return () => window.removeEventListener("resize", redraw);
  }, [series]);
  return <div id="chart" ref={ref} />;
}

function drawChart(host, series) {
  if (!host) return;
  const root = d3.select(host);
  root.selectAll("*").remove();
  const width = host.clientWidth || 720;
  const height = 360;
  const margin = { top: 16, right: 24, bottom: 34, left: 44 };
  const svg = root.append("svg").attr("viewBox", [0, 0, width, height]);
  const data = series.map((d) => ({ ...d, month: new Date(d.month), weighted_crashes: +d.weighted_crashes }));
  const x = d3.scaleTime().domain(d3.extent(data, (d) => d.month)).range([margin.left, width - margin.right]);
  const y = d3.scaleLinear().domain([0, d3.max(data, (d) => d.weighted_crashes) || 1]).nice().range([height - margin.bottom, margin.top]);
  const line = d3.line().x((d) => x(d.month)).y((d) => y(d.weighted_crashes));
  const cohorts = d3.group(data, (d) => d.cohort);

  svg.append("g").attr("class", "axis").attr("transform", `translate(0,${height - margin.bottom})`).call(d3.axisBottom(x).ticks(5).tickSizeOuter(0));
  svg.append("g").attr("class", "axis").attr("transform", `translate(${margin.left},0)`).call(d3.axisLeft(y).ticks(4).tickSizeOuter(0));
  svg.append("line").attr("x1", margin.left).attr("x2", width - margin.right).attr("y1", y(0)).attr("y2", y(0)).attr("stroke", "#111111");

  for (const [name, values] of cohorts) {
    const color = name.includes("camera") ? "#E2231A" : "#555049";
    svg.append("path").datum(values).attr("fill", "none").attr("stroke", color).attr("stroke-width", 2).attr("d", line);
    const last = values[values.length - 1];
    svg
      .append("text")
      .attr("x", x(last.month) - 4)
      .attr("y", y(last.weighted_crashes) - 8)
      .attr("text-anchor", "end")
      .attr("font-size", 13)
      .attr("font-weight", 700)
      .attr("fill", color)
      .text(name);
  }
}

function RecommendationSection({
  recommended,
  cameras,
  topN,
  setTopN,
  segments,
  showAllRoads,
  setShowAllRoads,
  recommendedFeatures,
  selectedSiteId,
  selectedFeature,
  setSelectedSiteId,
}) {
  return (
    <section className="recommend">
      <div className="section-rule" />
      <div className="recommend-head">
        <div>
          <h2>Where to put them next</h2>
          <p>Use the selector to widen or narrow the shortlist. Click a card to zoom the map to that recommendation.</p>
        </div>
        <label>
          <span>Top N</span>
          <input type="range" min="5" max="30" value={topN} step="1" onChange={(event) => setTopN(+event.target.value)} />
          <b>{topN}</b>
        </label>
        <label className="toggle-control">
          <input type="checkbox" checked={showAllRoads} onChange={(event) => setShowAllRoads(event.target.checked)} />
          <span>Show all roads</span>
        </label>
      </div>
      <div className="recommend-layout">
        <div className="recommend-map-shell">
          <RecommendationMap
            recommended={recommended}
            cameras={cameras}
            segments={segments}
            topN={topN}
            selectedFeature={selectedFeature}
            showAllRoads={showAllRoads}
          />
          <MapLegend compact />
        </div>
        <div className="cards">
          {recommendedFeatures.map((feature) => (
            <SiteCard
              key={feature.properties.segment_id}
              feature={feature}
              selected={feature.properties.segment_id === selectedSiteId}
              onClick={() => setSelectedSiteId(feature.properties.segment_id)}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

function RecommendationMap({ recommended, cameras, segments, topN, selectedFeature, showAllRoads }) {
  const ref = useRef(null);
  const mapRef = useRef(null);
  const readyRef = useRef(false);

  const filtered = useMemo(() => ({ ...recommended, features: recommended.features.slice(0, topN) }), [recommended, topN]);
  const selected = useMemo(() => ({ type: "FeatureCollection", features: selectedFeature ? [selectedFeature] : [] }), [selectedFeature]);

  useEffect(() => {
    if (!ref.current || mapRef.current) return undefined;
    const map = new maplibregl.Map({
      container: ref.current,
      style: BASE_STYLE,
      center: [-87.67, 41.84],
      zoom: 10.1,
      attributionControl: false,
    });
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
    mapRef.current = map;
    map.on("load", () => {
      map.addSource("top-sites", { type: "geojson", data: filtered });
      map.addSource("selected-site", { type: "geojson", data: selected });
      map.addSource("all-roads", { type: "geojson", data: segments });
      map.addSource("rec-cameras", { type: "geojson", data: cameras });
      map.addLayer({
        id: "all-roads-risk",
        type: "line",
        source: "all-roads",
        paint: {
          "line-color": ["interpolate", ["linear"], ["coalesce", ["get", "weighted_crashes"], 0], 0, "#D8D5CD", 8, "#F2C14E", 28, "#E2231A"],
          "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.35, 13, 2.8],
          "line-opacity": showAllRoads ? 0.54 : 0,
        },
      });
      map.addLayer({
        id: "top-sites-line",
        type: "line",
        source: "top-sites",
        paint: {
          "line-color": "#E2231A",
          "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3, 13, 8],
          "line-opacity": 0.9,
        },
      });
      map.addLayer({
        id: "selected-site-halo",
        type: "line",
        source: "selected-site",
        paint: {
          "line-color": "#111111",
          "line-width": ["interpolate", ["linear"], ["zoom"], 9, 7, 13, 13],
          "line-opacity": 0.9,
        },
      });
      map.addLayer({
        id: "selected-site-line",
        type: "line",
        source: "selected-site",
        paint: {
          "line-color": "#E2231A",
          "line-width": ["interpolate", ["linear"], ["zoom"], 9, 4, 13, 8],
          "line-opacity": 1,
        },
      });
      map.addLayer({
        id: "top-sites-label",
        type: "symbol",
        source: "top-sites",
        layout: {
          "symbol-placement": "line-center",
          "text-field": ["concat", "#", ["to-string", ["get", "rank"]]],
          "text-size": 13,
          "text-font": ["Open Sans Bold"],
          "text-allow-overlap": false,
        },
        paint: { "text-color": "#111111", "text-halo-color": "#F4F2ED", "text-halo-width": 2 },
      });
      map.addLayer({
        id: "rec-camera-pins",
        type: "circle",
        source: "rec-cameras",
        paint: {
          "circle-color": "#111111",
          "circle-radius": 2.5,
          "circle-stroke-color": "#F4F2ED",
          "circle-stroke-width": 1,
          "circle-opacity": 0.55,
        },
      });
      readyRef.current = true;
      fitFeatures(map, selectedFeature ? [selectedFeature] : filtered.features, Boolean(selectedFeature));
    });
    return () => map.remove();
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;
    map.getSource("top-sites").setData(filtered);
    map.getSource("selected-site").setData(selected);
    fitFeatures(map, selectedFeature ? [selectedFeature] : filtered.features, Boolean(selectedFeature));
  }, [filtered, selected, selectedFeature]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current || !map.getLayer("all-roads-risk")) return;
    map.setPaintProperty("all-roads-risk", "line-opacity", showAllRoads ? 0.54 : 0);
  }, [showAllRoads]);

  return <div className="recommend-map" ref={ref} />;
}

function fitFeatures(map, features, close = false) {
  const bounds = new maplibregl.LngLatBounds();
  features.forEach((feature) => eachCoord(feature.geometry, (coord) => bounds.extend(coord)));
  if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: close ? 104 : 42, maxZoom: close ? 14.2 : 12.2, duration: 600 });
}

function eachCoord(geometry, fn) {
  if (!geometry) return;
  if (geometry.type === "Point") fn(geometry.coordinates);
  if (geometry.type === "LineString" || geometry.type === "MultiPoint") geometry.coordinates.forEach(fn);
  if (geometry.type === "MultiLineString" || geometry.type === "Polygon") geometry.coordinates.flat(1).forEach(fn);
  if (geometry.type === "MultiPolygon") geometry.coordinates.flat(2).forEach(fn);
}

function SiteCard({ feature, selected, onClick }) {
  const p = feature.properties;
  const rationale = String(p.rationale || "");
  return (
    <button type="button" className={`site-card ${selected ? "is-selected" : ""}`} onClick={onClick}>
      <span className="rank">#{p.rank}</span>
      <h3>{p.street_label || "Unnamed segment"}</h3>
      <span className="benefit">{fmt(p.expected_prevented_per_year)}</span>
      <span className="ci">
        {fmt(p.ci_low_prevented_per_year)}-{fmt(p.ci_high_prevented_per_year)} weighted crashes/yr
      </span>
      <span className="rationale">{rationale}</span>
    </button>
  );
}

function Methodology({ effect, sensitivity }) {
  const rows = sensitivity.map((row) => (
    <tr key={`${row.test}-${row.value}`}>
      <td>{row.test.replaceAll("_", " ")}</td>
      <td>{row.value}</td>
      <td>{row.attribution_rate === undefined ? row.top10_overlap_with_base : pct(row.attribution_rate)}</td>
    </tr>
  ));
  return (
    <section className="methodology">
      <div className="section-rule" />
      <div className="eyebrow">Methodology</div>
      <h2>How the ranking works</h2>
      <div className="method-grid">
        <MethodBlock number="1" title="Clean and snap" copy="Crashes, cameras, and centerlines are projected to a metric CRS. Geocoded crashes are snapped to the nearest centerline segment within 50 meters." />
        <MethodBlock number="2" title="Weight severity" copy="Fatal, incapacitating, and non-incapacitating injury crashes receive larger weights. Speed-related contributing causes receive an additional multiplier." />
        <MethodBlock number="3" title="Estimate effect" copy={`In-window go-live cameras are compared with uncovered controls using monthly before/after counts. The current ranking uses ${effect.effect.method}.`} />
        <MethodBlock number="4" title="Score candidates" copy="Uncovered segments above the minimum burden threshold are scored by annual injury-weighted crash burden times the selected effect size." />
        <MethodBlock number="5" title="De-cluster" copy="Nearby high-scoring segments are thinned so the final top list spans corridors instead of stacking one hotspot." />
        <MethodBlock number="6" title="Flag caveats" copy="Legal Children's Safety Zone eligibility is not evaluated in v1, so every site is flagged for follow-up siting review." />
      </div>
      <div className="sensitivity">
        <h3>Sensitivity checks</h3>
        <table>
          <thead>
            <tr>
              <th>check</th>
              <th>value</th>
              <th>result</th>
            </tr>
          </thead>
          <tbody>{rows}</tbody>
        </table>
      </div>
    </section>
  );
}

function MethodBlock({ number, title, copy }) {
  return (
    <article className="method-block">
      <span>{number}</span>
      <h3>{title}</h3>
      <p>{copy}</p>
    </article>
  );
}

createRoot(document.getElementById("root")).render(<App />);
