// Sunrise and sunset from the standard solar-position formula (accurate to about a minute or two).
// Used by the backup forecast, which doesn't come with sun times.

const DAY = 86400000;
const rad = Math.PI / 180;
const toJulian = (ms) => ms / DAY + 2440587.5;
const fromJulian = (j) => (j - 2440587.5) * DAY;

/**
 * Sunrise and sunset (epoch ms) for the local day containing `localNoonMs`, at lat/lon in degrees
 * (east positive). Either is null during polar day or night.
 */
export function sunTimes(localNoonMs, lat, lon) {
  const n = Math.round(toJulian(localNoonMs) - 2451545.0 + 0.0008 + lon / 360);
  const jStar = n - lon / 360;
  const M = (357.5291 + 0.98560028 * jStar) % 360;
  const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const lambda = (M + C + 180 + 102.9372) % 360;
  const transit = 2451545.0 + jStar + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * lambda * rad);
  const sinDec = Math.sin(lambda * rad) * Math.sin(23.4397 * rad);
  const cosDec = Math.cos(Math.asin(sinDec));
  const cosH = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * sinDec) / (Math.cos(lat * rad) * cosDec);
  if (cosH > 1 || cosH < -1) return { sunrise: null, sunset: null };
  const h = Math.acos(cosH) / rad / 360;
  return { sunrise: fromJulian(transit - h), sunset: fromJulian(transit + h) };
}
