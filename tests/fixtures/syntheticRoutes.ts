/**
 * Pure deterministic synthetic GPX 1.1 route generators for standalone CI.
 * Zero third-party route data, zero external dependencies.
 */

function buildGpxXml(name: string, points: Array<{ lat: number; lon: number; ele: number }>): string {
  const trkpts = points
    .map(
      (p) =>
        `<trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"><ele>${p.ele.toFixed(1)}</ele></trkpt>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="Vivaldi Synthetic Fixtures"><trk><name>${name}</name><trkseg>${trkpts}</trkseg></trk></gpx>`;
}

/**
 * Generates a synthetic track by cumulative distance segments.
 * Each segment advances distance linearly along a gentle latitude/longitude arc.
 */
function generateProfileTrack(
  name: string,
  startLat: number,
  startLon: number,
  startEle: number,
  segments: ReadonlyArray<{ distKm: number; deltaEleM: number; steps: number }>,
): string {
  const points: Array<{ lat: number; lon: number; ele: number }> = [];
  let lat = startLat;
  let lon = startLon;
  let ele = startEle;
  // At ~46 deg N: 1 deg lat ≈ 111.15 km; heading due north keeps Haversine distance exact.
  const kmPerDegLat = 111.15;

  points.push({ lat, lon, ele });
  for (const seg of segments) {
    const dLat = seg.distKm / kmPerDegLat / seg.steps;
    const dEle = seg.deltaEleM / seg.steps;
    for (let i = 1; i <= seg.steps; i++) {
      lat += dLat;
      ele += dEle;
      points.push({ lat, lon, ele });
    }
  }
  return buildGpxXml(name, points);
}

/**
 * Synthetic Dolomite-style queen stage (~136 km, ~3,400 m D+, 6 alpine climbs with valleys).
 */
export function makeDolomiteQueenStageGpx(): string {
  return generateProfileTrack("Synthetic Dolomite Queen Stage", 46.54, 11.88, 1510, [
    { distKm: 6.0, deltaEleM: 365, steps: 120 },   // Climb 1
    { distKm: 8.0, deltaEleM: -320, steps: 100 },  // Descent
    { distKm: 4.0, deltaEleM: 25, steps: 60 },     // Valley
    { distKm: 9.2, deltaEleM: 635, steps: 160 },   // Climb 2
    { distKm: 11.0, deltaEleM: -740, steps: 140 }, // Descent
    { distKm: 7.0, deltaEleM: 40, steps: 90 },     // Valley
    { distKm: 9.9, deltaEleM: 920, steps: 180 },   // Climb 3
    { distKm: 14.0, deltaEleM: -880, steps: 160 }, // Descent
    { distKm: 6.0, deltaEleM: 30, steps: 80 },     // Valley
    { distKm: 8.5, deltaEleM: 540, steps: 150 },   // Climb 4
    { distKm: 10.0, deltaEleM: -610, steps: 130 }, // Descent
    { distKm: 5.5, deltaEleM: 15, steps: 70 },     // Valley
    { distKm: 10.5, deltaEleM: 640, steps: 170 },  // Climb 5
    { distKm: 9.0, deltaEleM: -480, steps: 120 },  // Descent
    { distKm: 4.4, deltaEleM: 290, steps: 90 },    // Climb 6
    { distKm: 8.0, deltaEleM: -320, steps: 100 },  // Finish descent
  ]);
}

/**
 * Synthetic Lombardy-style hilly classic (~105 km, 4 distinct climbs including a steep wall).
 */
export function makeLombardiaStyleGpx(): string {
  return generateProfileTrack("Synthetic Lombardy Classic", 45.80, 9.08, 220, [
    { distKm: 14.0, deltaEleM: 20, steps: 140 },
    { distKm: 8.5, deltaEleM: 530, steps: 140 },   // Climb 1
    { distKm: 10.0, deltaEleM: -490, steps: 120 },
    { distKm: 12.0, deltaEleM: 30, steps: 120 },
    { distKm: 2.0, deltaEleM: 230, steps: 80 },    // Climb 2 (short steep wall)
    { distKm: 9.0, deltaEleM: -260, steps: 110 },
    { distKm: 13.0, deltaEleM: 15, steps: 130 },
    { distKm: 6.5, deltaEleM: 420, steps: 120 },   // Climb 3
    { distKm: 8.0, deltaEleM: -410, steps: 100 },
    { distKm: 10.0, deltaEleM: 10, steps: 100 },
    { distKm: 4.8, deltaEleM: 340, steps: 100 },   // Climb 4
    { distKm: 7.2, deltaEleM: -330, steps: 90 },
  ]);
}

/**
 * Synthetic flat river-valley granfondo (~110 km, < 40 m D+, 0 climbs).
 */
export function makeFlatPoValleyGpx(): string {
  return generateProfileTrack("Synthetic Flat Valley Loop", 44.83, 11.62, 12, [
    { distKm: 27.5, deltaEleM: 8, steps: 200 },
    { distKm: 27.5, deltaEleM: -6, steps: 200 },
    { distKm: 27.5, deltaEleM: 10, steps: 200 },
    { distKm: 27.5, deltaEleM: -8, steps: 200 },
  ]);
}

/**
 * Synthetic multi-climb Romagna-style endurance GPX (~150 km, 7 rolling climbs).
 */
export function makeRollingSevenClimbsGpx(): string {
  return generateProfileTrack("Synthetic Rolling 7 Climbs", 44.19, 12.40, 15, [
    { distKm: 20.0, deltaEleM: 30, steps: 150 },
    { distKm: 6.0, deltaEleM: 300, steps: 100 },
    { distKm: 8.0, deltaEleM: -260, steps: 90 },
    { distKm: 5.5, deltaEleM: 350, steps: 100 },
    { distKm: 7.0, deltaEleM: -320, steps: 85 },
    { distKm: 6.5, deltaEleM: 370, steps: 110 },
    { distKm: 9.0, deltaEleM: -350, steps: 100 },
    { distKm: 4.8, deltaEleM: 390, steps: 100 },
    { distKm: 8.0, deltaEleM: -360, steps: 95 },
    { distKm: 7.2, deltaEleM: 410, steps: 115 },
    { distKm: 9.0, deltaEleM: -390, steps: 100 },
    { distKm: 5.8, deltaEleM: 360, steps: 100 },
    { distKm: 8.0, deltaEleM: -340, steps: 90 },
    { distKm: 6.2, deltaEleM: 330, steps: 100 },
    { distKm: 19.0, deltaEleM: -380, steps: 140 },
  ]);
}

/**
 * Synthetic oversized GPX strictly exceeding MAX_GPX_BYTES (2,000,000 B) for 413 testing.
 */
export function makeOversizedGpxXml(): string {
  const chunk = `<trkpt lat="46.500000" lon="11.800000"><ele>1500.0</ele><desc>SyntheticPaddingPoint1234567890</desc></trkpt>`;
  const repeats = Math.ceil(2_050_000 / chunk.length);
  return `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1"><trk><name>Oversized</name><trkseg>${chunk.repeat(repeats)}</trkseg></trk></gpx>`;
}
