# Fairweather

A weather app built to avoid expensive subscriptions and to have the features I wanted.

A weather app for iPhone that installs from Safari, with no App Store needed. It's a web app (PWA), so it
works on any phone or computer, opens full-screen from the Home Screen, and keeps working offline with the
last forecast it loaded.

## What it shows
- **Current conditions:** temperature, feels-like, wind and gusts, humidity, barometric pressure with a
  rising/steady/falling trend, air quality, UV index, sunrise and sunset, and an optional Snow tile (snow on the
  ground, new snow in the next 24 hours, freezing level).
- **Forecast confidence:** switch on "Range of model runs" for the Temperature, Pressure or Wind (gusts) graph
  (Settings › Forecast graph) to shade a band around its line: the middle 80% of the 31 runs of the GFS ensemble
  (Open-Meteo's ensemble service). It's narrow for tomorrow and wide later in the week, so you can see how sure the
  forecast is. A band is the line plus and minus the runs' spread, so it always wraps the line you see (the line
  itself is Open-Meteo's blend of models); tapping an hour reads its range. Ranges are fetched only while
  switched on and their graph is showing, all in one request (each adds about 3 requests to Open-Meteo's
  allowance), at most every 6 hours per place, and saved with the forecast. If the service doesn't answer, or the
  NWS backup is showing, there's simply no band. A band shows how much the model runs disagree; it isn't a
  guarantee that the weather will fall inside it.
- **Rain in the next 2 hours:** when rain or snow is falling or due within 2 hours, the current conditions say so
  ("Rain starting in about 25 min", "Light snow, stopping in about 40 min") above a chart of 15-minute bars showing
  how hard it falls. From Open-Meteo's 15-minute forecast; hidden on dry days and during the NWS backup.
- **Forecast graph:** up to 10 days (7 by default), hour by hour, in up to seven panels on one time axis:
  - temperature, with daily highs and lows and weather icons; optionally a dotted dew point line and a band
    showing how much the model runs disagree (see Forecast confidence below)
  - precipitation (rain, showers, snow) with low, mid and high cloud cover
  - wind speed, gusts (optionally with a range band) and direction arrows
  - barometric pressure (optionally with a range band)
  - humidity, and UV index with its Low → Extreme bands (both optional)
  - snow depth on the ground, with each day's new snow (optional)
  - freezing level, with a dashed line at the place's own elevation: when the freezing level drops below it,
    precipitation there falls as snow (optional)
  - pressure change over the previous 3 hours (optional): blue bars when rising, red when falling, grey when
    steady (within 1 hPa, the same rule as the pressure tile). A change of 6 hPa (0.18 inHg) or more in 3 hours
    is labeled "fast"; fast falls often come before storms and wind

  Tap the graph to pick an hour, then open **Details** (the row above the graph, with a chevron) to read every value
  for that hour (at "Now" it shows the same values as the tiles). Details are closed until you open them, and the app
  remembers how you left them; "Reset layout to default" closes them. Scroll sideways to see the whole week. A
  one-time hint says so, and the right edge fades while there's more to scroll to. The
  daily highs and lows on the graph are the same numbers as the 7-day list.
  **Full screen:** the button next to "Forecast graph" opens it full screen, with the panels fitted to the
  screen height. Turn the phone sideways for a wider view (about 3 days across); this needs Portrait
  Orientation Lock off, since iPhone doesn't let web apps rotate themselves. The selected hour and the part
  of the forecast in view are kept when you turn the phone.
- **Moon:** phase-accurate moon icons everywhere (flipped for the southern hemisphere), and a moon icon for each day in
  the 7-day forecast (data from Open-Meteo).
- **Radar map:** the last 2 hours of radar around the place, with play/pause, a time slider and a
  full-screen mode you can pan and zoom (tap the map or the full-screen button to open it). NOAA/NWS radar for the lower 48 states, RainViewer elsewhere.
- **Next 7 days.** Tap a day (the chevron shows it opens) to read the National Weather Service forecast text.
- **Severe weather alerts** (US) as a banner; tap for full details and instructions.
- **Locations:** use your current location, search by city, "City, State" or ZIP code, and save
  **favorites**. Swipe left or right to move between them. Favorites are stored on the phone. Tap the star while
  viewing your current location to save the spot you're at now; that favorite stays put when you move on. The star is
  filled whenever you're within 2 km (about 1.2 miles) of a favorite, since a phone's location shifts a little.
- **Settings** (gear button):
  - Appearance: Automatic (follows the phone's light/dark setting), Light or Dark. Light uses the "Ocean"
    colors and Dark the "Midnight" colors.
  - Units for each measurement: temperature (°F/°C), wind (mph, km/h, m/s, knots), precipitation (in/mm)
    and pressure (inHg/hPa), with quick **US** and **Metric** presets.
  - Main screen: show, hide and reorder the Next 7 days, Forecast graph and Radar sections (in that order by
    default).
  - Forecast graph: time period (a slider from 1 to 10 days; periods over 7 days use Open-Meteo, since
    NWS forecasts stop at 7 days), and show, hide and reorder the Temperature, Precipitation & clouds, Wind
    and Pressure graphs, plus Humidity, UV index, Pressure change (3 h), Snow depth and Freezing level graphs
    (off by default). Extras (off by default): a
    feels-like line and a dew point line on the Temperature graph, a chance-of-precipitation row on the
    Precipitation graph, and "Range of model runs" on the Temperature, Pressure and Wind graphs (see Forecast
    confidence).
  - Current conditions: show, hide and reorder the Wind, Humidity, Pressure, Air quality, UV index, Sunrise & sunset and
    Snow (off by default). Snow depth and elevations follow the precipitation unit (in and ft, or cm and m).
  - Settings are saved on the phone; "Reset layout to default" restores the original layout.
  - About: app version, where the current conditions come from for the place you're viewing (a nearby
    NWS station, Open-Meteo's model, or the saved forecast when offline), and data credits.
- **When Open-Meteo doesn't answer:** each try waits 6 seconds, and the app tries a second time on a fresh
  connection (a stalled connection usually recovers), then (for US places) uses the National Weather Service
  forecast instead, with a note saying so; pressure (and its graphs), cloud layers, UV, air quality, snow depth,
  freezing level and the rain note are unavailable until
  Open-Meteo is back, and the app switches back automatically (it checks again after 15 seconds and 45 seconds, then every 2 minutes). Outside the US it
  shows saved weather or "Couldn't reach the forecast service" ("No connection" only when the phone is offline).
  Settings › About → "Open-Meteo connection" shows how forecast requests went on this phone over the last 7 days:
  how many failed, and how many answered slowly (4 seconds or more). Tap the row (chevron; folded away by default)
  for the last 10 failures in plain words ("no answer in 6 s", "couldn't connect", "too many requests (429)",
  "server error (503)"), each with notes: first try or retry, a background save of another place, right after
  opening the app, and whether other sites were reachable at that moment (a quick check of the National Weather
  Service, which tells a dropped connection from an Open-Meteo-specific problem). Only times and error types are
  kept on the phone (no places); "Clear" empties it.
- **Works with no connection:** every forecast is saved on the phone, and your current location and
  favorites are saved in the background (refreshed when over 30 minutes old). With no connection the app
  shows the saved weather with a "No connection · showing weather saved X ago" note. If the saved reading
  is old, current conditions switch to the saved forecast for the current hour. The radar needs a connection.

- **Support:** a "Support Fairweather" link at the bottom of the main screen opens the Ko-fi page
  (https://ko-fi.com/H0F32BLQ93). The app stays free; tips are optional. A **Share** button beside it shares the
  app's link (https://aarnrssll.github.io/Fairweather/) through the phone's share sheet, or copies it where there's
  no share sheet.

## Data sources (all free, no API keys)
| Source | Used for |
|---|---|
| [National Weather Service](https://www.weather.gov/documentation/services-web-API) (NOAA), US only | Observed current conditions from a nearby station (within 30 km, under 90 minutes old), forecast text, alerts, place names for your location |
| [Open-Meteo](https://open-meteo.com/) (CC BY 4.0) | Hourly and daily forecast, the forecast graph, air quality, place search; also current conditions outside the US or when NWS is unavailable |
| [BigDataCloud](https://www.bigdatacloud.com/) reverse geocoding | Place name for your location outside the US |
| [NOAA/NWS MRMS radar](https://opengeo.ncep.noaa.gov/) | Radar for the lower 48 states (base reflectivity, every ~2 min) |
| [RainViewer](https://www.rainviewer.com/api.html) | Radar outside the lower 48 (free for personal use, with credit) |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) | Base map under the radar |

The map uses [Leaflet](https://leafletjs.com/) 1.9.4, included in `vendor/leaflet` (BSD-2-Clause). Text is set in
[Barlow and Barlow Condensed](https://github.com/jpt/barlow) by Jeremy Tribby, included in `vendor/fonts` (SIL Open
Font License 1.1, see `vendor/fonts/OFL-*.txt`).

## License and credits
Fairweather's own code is released under the [MIT License](LICENSE), © 2026 Aaron Russell. Files in `vendor/` keep
their own licenses: Leaflet (BSD-2-Clause) and the Barlow fonts (SIL Open Font License 1.1).

Weather, radar and map data come from outside services, each under its own terms:
- Weather data by [Open-Meteo.com](https://open-meteo.com/), licensed
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Open-Meteo's free service is for non-commercial use;
  anyone running this code commercially needs their own arrangement with them.
- US observations, forecast text, alerts and radar: [National Weather Service](https://www.weather.gov/) and NOAA
  (US government data).
- Radar outside the lower 48: [RainViewer](https://www.rainviewer.com/api.html) (free for personal use, with credit).
- Map: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, drawn with
  [Leaflet](https://leafletjs.com/) by Volodymyr Agafonkin and contributors.
- Place names outside the US: [BigDataCloud](https://www.bigdatacloud.com/).
- Type: [Barlow](https://github.com/jpt/barlow) by Jeremy Tribby and contributors.

The same credits are in the app under Settings › About. The tests use [Playwright](https://playwright.dev/)
(Apache-2.0), which is not part of the app.

## Design
"Weather instrument": the look borrows from barometers, aviation and marine charts and pressure maps.
- **Colors:** chart paper and ink, with aeronautical-chart blue as the one accent (links, buttons, selection,
  the graph's "now" line). Ocean (light) and Midnight (dark) use the same roles; every text color passes 4.5:1
  contrast (checked by the tests).
- **Type:** Barlow for text, Barlow Condensed for numbers read at a glance (the temperature, readouts, 7-day
  highs and lows, graph axes). Sentence case throughout, no ALL CAPS.
- **The current conditions** are the one instrument face on the page. Isobar lines behind the temperature are
  spaced by the 3-hour pressure change (wide when steady, tight when it changes fast), as on a pressure map. The
  readouts below are divided by fine rules. Other sections sit directly on the
  page under their headings.

Under the condition tiles, a source line says where "now" comes from ("Station KBJC · 12 min ago", "Model
estimate", "Forecast for this hour" or "NWS forecast"), with a note there when NWS data didn't load.

## Install on your iPhone
1. Open **https://aarnrssll.github.io/Fairweather/** in Safari.
2. Tap the **Share** button, then **Add to Home Screen**.
3. Open it from the new icon. Allow location access when asked if you want "Current location".

The welcome screen's install help adapts to the device: Safari steps on iPhone/iPad, Chrome steps on Android, and
Chrome/Edge steps on a computer.
The same steps are in Settings under **Install** (hidden once the app runs from the Home Screen).

## Publishing (one-time setup)
The site deploys to GitHub Pages automatically on every push to `main` (`.github/workflows/pages.yml`).
1. On a free GitHub plan the repository must be **public** for Pages to work.
2. Repository **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Merge to `main` (or run the workflow from the Actions tab).

The site address follows the repository name (`https://aarnrssll.github.io/<repository>/`). If the
repository is renamed, the old address stops working: redeploy, then add the app to the Home Screen again
from the new address. The app itself uses relative paths, so it works at any address.

Updates reach phones on their own: the deploy stamps each build with its commit id (shown at the bottom of
Settings → About as "App version …"), the app checks for a new version whenever it's opened or brought back to the
foreground, and reloads itself once the new version is installed. With a connection, the app always loads
the latest files; the saved copy is only used offline.

## Development
Plain HTML, CSS and JavaScript modules, with no build step and no dependencies.
```
python3 -m http.server 8000       # then open http://localhost:8000
npm test                          # end-to-end test (after: npm ci && npx playwright install chromium)
tests/record-fixtures.sh          # re-record the API responses the test replays
```
Tests run automatically on GitHub: on every push to a working branch (shown as a check on pull
requests), and before each deploy of `main`, which is only published if they pass.

**Changing saved settings:** if a change means settings already saved on phones need updating (for
example a new tile or graph that saved layouts should get), raise `SETTINGS_VERSION` in
`js/settings.js` and add an upgrade step to `MIGRATIONS`. New app scripts must be added to the list in
`sw.js` (a test checks this).

| File | What it does |
|---|---|
| `js/app.js` | App state, choosing a place, loading weather, drawing the main screen |
| `js/sections/` | Main-screen sections: current conditions, 7-day forecast, alerts, footer |
| `js/settings.js` | Units, appearance, layout, and the settings version with its upgrade steps |
| `js/storage.js`, `js/cache.js` | Saving on the phone; saved forecasts for offline use |
| `js/gestures.js`, `js/theme.js`, `js/updates.js` | Swipe/pull gestures; applying Light/Dark; app updates |
| `js/meteogram.js` | The forecast graph (hand-drawn SVG) |
| `js/weather.js` | Combines NWS and Open-Meteo into one model |
| `js/sources/nws.js`, `js/sources/openmeteo.js` | API clients |
| `js/radar.js` | Radar map (Leaflet + NOAA/RainViewer) |
| `js/places.js`, `js/locations-sheet.js` | Favorites, current location, search |
| `js/settings-sheet.js` | Settings: units, section and tile order/visibility |
| `js/format.js`, `js/icons.js` | Units, formatting, weather icons |
| `sw.js` | Service worker (offline app shell) |
| `tools/make-icons.mjs` | Draws the app icon at every size (`node tools/make-icons.mjs icons`) |
