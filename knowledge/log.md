# Bundle History

## 2026-12-28

* **v1.1.0 Release Alignment**: Bumped server, skills, and manifest metadata to `1.1.0`, added lightweight (`< 60 kg`) / heavy (`> 85 kg`) `CdA` and group-training guidance alongside off-road MTB/XCO singletrack domain boundary guardrails in `rules/AGENTS.md` and pacing/performance-analysis skills, and refreshed human-first `README.md` and plugin onboarding prompts while keeping all OKF cards at `status: draft` (`process:vivaldi-mcp-ci`, `human-actors=0`).
* **Physiology, 4-Skill Alignment & Calibrated GPX Context**: Added the fifth OKF v0.3 concept card ([Physiology and Performance Analysis](concepts/physiology-and-performance-analysis.md)) covering Coggan/Tanaka/Karvonen zones, power-space 2P/Morton-3P CP and W′ modeling, 2-hour durability drift, FatMax substrate oxidation, and canonical NP/TSS/`hrTSS` post-ride benchmarking. Aligned bundle documentation with the expanded 4-skill AAIF Agent Skills architecture (`cycling-race-pacing`, `endurance-fueling`, `cycling-training-plan`, `cycling-performance-analysis`) and synchronized [Analyze Route GPX](computations/analyze-route-gpx.md) and [Optimize Climb Pacing](computations/optimize-climb-pacing.md) contracts with `rideContext` (`training`, `granfondo`, `race`), `routeQualityWarnings`, enriched climb outputs (`startKm`, `endKm`, `endElevationM`, `workKj`), and transparent `fuelingEstimate` coupling. All cards remain `status: draft` (`process:vivaldi-mcp-ci`, `human-actors=0`).

## 2026-12-26

* **Creation**: Initialized OKF v0.3 bundle under `knowledge/` with four domain concept cards, verified peer-reviewed citations, and five `type: Attested Computation` contracts aligned with `schemas/*.input.schema.json`. Automated verification is recorded as `process:vivaldi-mcp-ci` (`machine-confirmed`); human sign-off (`human:` review) remains pending owner review, and `attester` scripts are intentionally omitted until runtime receipt verification is implemented.
