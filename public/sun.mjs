// Where the sun is directly overhead at a given moment (the "subsolar
// point"). Used to light the day side of the globe.
//
// Input:  a Date (or milliseconds since 1970)
// Output: { lat, lng } in degrees. lat is between -23.44 and +23.44
//         (the tropics); lng is between -180 and 180.
//
// Uses the standard low-precision formulas from the U.S. Naval Observatory,
// accurate to about a degree, which is plenty for a globe.

export function sunPosition(date) {
  const rad = Math.PI / 180;
  const d = date / 864e5 - 10957.5; // days since 1 Jan 2000, 12:00 UTC
  const g = (357.529 + 0.98560028 * d) * rad;
  const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const e = (23.439 - 0.00000036 * d) * rad;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)) / rad;
  const lat = Math.asin(Math.sin(e) * Math.sin(L)) / rad;
  const gmst = (((18.697374558 + 24.06570982441908 * d) % 24) + 24) % 24;
  const lng = ((((ra - gmst * 15) % 360) + 540) % 360) - 180;
  return { lat, lng };
}
