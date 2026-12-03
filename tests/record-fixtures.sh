#!/usr/bin/env bash
# Re-record the API responses the smoke test replays. Needs network access to the weather services.
set -euo pipefail
cd "$(dirname "$0")/fixtures"
H='hourly=temperature_2m,apparent_temperature,relative_humidity_2m,dew_point_2m,uv_index,precipitation,rain,showers,snowfall,precipitation_probability,cloud_cover_low,cloud_cover_mid,cloud_cover_high,wind_speed_10m,wind_gusts_10m,wind_direction_10m,pressure_msl,weather_code,is_day,snow_depth,freezing_level_height'
M='minutely_15=precipitation,rain,snowfall&forecast_minutely_15=16'
C='current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day,wind_speed_10m,wind_gusts_10m,wind_direction_10m,pressure_msl,precipitation'
D='daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,snowfall_sum,sunrise,sunset,uv_index_max,moon_phase'
OM="https://api.open-meteo.com/v1/forecast?timezone=auto&timeformat=unixtime&past_days=1&forecast_days=7&$C&$H&$D&$M"
AQ='https://air-quality-api.open-meteo.com/v1/air-quality?current=us_aqi,pm2_5&timezone=auto'
NWS=(-H 'Accept: application/geo+json' -A 'weather-app-fixture-recorder')

# US: Georgetown, Colorado
curl -sf --max-time 30 --retry 3 --retry-all-errors "$OM&latitude=39.7061&longitude=-105.6975&elevation=2597" -o om-forecast-us.json
curl -sf --max-time 30 --retry 3 --retry-all-errors "$AQ&latitude=39.7061&longitude=-105.6975" -o om-air-us.json
curl -sf --max-time 30 --retry 3 --retry-all-errors "${NWS[@]}" "https://api.weather.gov/points/39.7061,-105.6975" -o nws-points.json
FC=$(python3 -c "import json;print(json.load(open('nws-points.json'))['properties']['forecast'])")
ST=$(python3 -c "import json;print(json.load(open('nws-points.json'))['properties']['observationStations'])")
curl -sf --max-time 30 --retry 3 --retry-all-errors "${NWS[@]}" "$FC" -o nws-forecast.json
# Gridpoint data for the NWS backup forecast, trimmed to the fields the app uses
GRID=$(python3 -c "import json;print(json.load(open('nws-points.json'))['properties']['forecastGridData'])")
curl -sf --max-time 30 --retry 3 --retry-all-errors "${NWS[@]}" "$GRID" | python3 -c "
import json,sys
p=json.load(sys.stdin)['properties']
keep=['updateTime','elevation','temperature','apparentTemperature','dewpoint','relativeHumidity','skyCover','windSpeed','windGust','windDirection','probabilityOfPrecipitation','quantitativePrecipitation','snowfallAmount','weather']
json.dump({'properties':{k:p[k] for k in keep if k in p}},open('nws-gridpoint.json','w'),separators=(',',':'))"
curl -sf --max-time 30 --retry 3 --retry-all-errors "${NWS[@]}" "$ST?limit=3" -o nws-stations.json
SID=$(python3 -c "import json;print(json.load(open('nws-stations.json'))['features'][0]['id'])")
curl -sf --max-time 30 --retry 3 --retry-all-errors "${NWS[@]}" "$SID/observations/latest" -o nws-observation.json

# Ensemble (GFS, 31 runs) for the confidence bands (temperature, pressure, gusts), trimmed to the first 3 days
curl -sf --max-time 30 --retry 3 --retry-all-errors "https://ensemble-api.open-meteo.com/v1/ensemble?latitude=39.7061&longitude=-105.6975&elevation=2597&hourly=temperature_2m,pressure_msl,wind_gusts_10m&models=gfs025&timezone=auto&timeformat=unixtime&forecast_days=10" | python3 -c "
import json,sys
d=json.load(sys.stdin); h=d['hourly']
out={k:d[k] for k in ('latitude','longitude','elevation','utc_offset_seconds','timezone')}
out['hourly']={k:v[:72] for k,v in h.items()}
json.dump(out,open('om-ensemble-gfs025.json','w'),separators=(',',':'))"

# Non-US: London
curl -sf --max-time 30 --retry 3 --retry-all-errors "$OM&latitude=51.5074&longitude=-0.1278" -o om-forecast-uk.json
curl -sf --max-time 30 --retry 3 --retry-all-errors "$AQ&latitude=51.5074&longitude=-0.1278" -o om-air-uk.json

# Search and reverse geocoding
curl -sf --max-time 30 --retry 3 --retry-all-errors "https://geocoding-api.open-meteo.com/v1/search?name=Georgetown&count=15&language=en&format=json" -o geo-georgetown.json
curl -sf --max-time 30 --retry 3 --retry-all-errors "https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=51.5074&longitude=-0.1278&localityLanguage=en" -o bdc-london.json

# Radar frame lists
curl -sf --max-time 40 --retry 3 --retry-all-errors "https://opengeo.ncep.noaa.gov/geoserver/conus/conus_bref_qcd/ows?service=WMS&request=GetCapabilities&version=1.3.0" -o noaa-radar-capabilities.xml
curl -sf --max-time 30 --retry 3 --retry-all-errors "https://api.rainviewer.com/public/weather-maps.json" -o rainviewer-maps.json
echo "Recorded fixtures in $(pwd)"
