---
name: granfondo-2027-guide
description: >-
  Guides grounded discovery of 2027 road granfondo events using search and fetch,
  honest reporting of missing GPX or climb data, excluded-circuit transparency,
  and handoff to pacing and fueling tools. Use when a user asks about 2027
  granfondo dates, locations, circuits, climbs, or race preparation.
license: Apache-2.0
metadata:
  author: Vivaldi Cycling
  version: "1.0.0"
---

# Granfondo 2027 Calendar & Preparation Guide

Follow this grounded two-step workflow whenever a user asks about 2027 granfondo or sportive events.

## 1. Search First (`search`)

Call **`search`** with structured filters when known:
- `query`: race name, city, or keyword (use `""` only when combined with country, region, month, or circuit filters)
- `country`: ISO-2 code (e.g., `"IT"`, `"FR"`, `"ES"`, `"CH"`, `"US"`)
- `region`: Italian region when filtering Italy (e.g., `"Toscana"`, `"Veneto"`, `"Lombardia"`, `"Emilia-Romagna"`)
- `month`: `1`–`12`
- `circuit`: `"it"`, `"uci-gfws"`, `"letape"`, or `"granfondo-series"`
- `minGainM` / `maxGainM`: optional elevation gain filter

Always inspect **`excludedNotice`** in the `search` response.

## 2. Fetch Specific Events (`fetch`)

Call **`fetch`** with the exact `id` returned by `search` before describing an event's links, distances, status, or climb list.

- Quote `date`, `status` (`date_confirmed` vs `date_tbc`), `distancesKm`, `elevationGainM`, and official URLs (`organiserUrl`, `enduUrl`, `guideUrl`, `url`) **verbatim** from the tool output.
- Always include the returned **`url`** (or official organiser link) so the rider can verify registrations and regulations directly.

## 3. Honesty & Transparency Rules

- **Missing 2027 climbs or GPX:** Many 2027 events have confirmed dates before the organiser publishes the final 2027 course. If `climbs` is absent or empty, state plainly that verified 2027 climb profiles are not yet in the catalog—**never invent climbs, gradients, or distances from memory**.
- **Bridged / prior-edition climbs:** When `climbEditionNote` indicates that climbs are derived from a prior edition's reference course, explicitly flag that the 2027 route should be re-checked with the organiser before race day.
- **GFNY exclusion transparency:** GFNY World Series events are intentionally excluded from this tool because their publisher restricts automated AI access. If a user asks specifically for a GFNY race, explain that plainly and point them to the official organiser website without fabricating dates or details.
- **No Strava data:** Do not suggest fetching Strava routes or segments. If the rider wants full route analysis, invite them to paste a GPX file they have permission to use into `analyze_route_gpx`.

## 4. Hand Off to Pacing & Fueling

Once verified climbs are available (from `fetch` or from the user):
1. Switch to the `cycling-race-pacing` workflow: clarify ambient temperature at altitude, bike profile (`CdA`), road surface (`Crr`), wind, and drafting if the rider wants a race-day plan.
2. Call **`optimize_climb_pacing`** with the event's climbs (or **`analyze_route_gpx`** if the user supplies a GPX track).
3. For long granfondos, chain into **`calculate_fueling_plan`** (`endurance-fueling` workflow) so pacing and nutrition align.
