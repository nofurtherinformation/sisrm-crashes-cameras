from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Config:
    data_dir: Path = Path("data")
    output_dir: Path = Path("outputs")
    snap_threshold_m: float = 50.0
    projected_crs: str = "EPSG:3435"
    source_crs: str = "EPSG:4326"
    min_candidate_weighted_crashes: float = 6.0
    top_n: int = 30
    decluster_radius_m: float = 700.0
    min_post_months_for_effect: int = 3
    speed_multiplier: float = 1.5

    @property
    def snap_threshold_projected(self) -> float:
        # EPSG:3435 is in feet.
        return self.snap_threshold_m * 3.28084

    @property
    def decluster_radius_projected(self) -> float:
        return self.decluster_radius_m * 3.28084


SEVERITY_WEIGHTS = {
    "FATAL": 10.0,
    "INCAPACITATING INJURY": 5.0,
    "NONINCAPACITATING INJURY": 2.0,
    "REPORTED, NOT EVIDENT": 1.0,
    "NO INDICATION OF INJURY": 0.2,
}

SPEED_CAUSE_PATTERNS = (
    "EXCEEDING",
    "SPEED",
    "FOLLOWING TOO CLOSELY",
    "FAILING TO REDUCE SPEED",
    "DISREGARDING TRAFFIC SIGNALS",
    "DISREGARDING STOP SIGN",
    "IMPROPER LANE USAGE",
)
