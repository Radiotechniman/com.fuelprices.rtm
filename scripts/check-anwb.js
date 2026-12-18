#!/usr/bin/env node
'use strict';

/**
 * Live ANWB & PDOK troubleshooting helper for Tankradar (com.fuelprices.rtm).
 *
 * Uses the exact same geocoding and ANWB API calls as the Homey app so you can
 * verify reported price differences directly against the live ANWB source.
 *
 * Examples:
 *   node scripts/check-anwb.js "Laren"
 *   node scripts/check-anwb.js "Zevenend 35, Laren" --radius 5 --fuel EURO95
 *   node scripts/check-anwb.js "1251RL" --filter "Willenborg" --raw
 */

const { geocode, getJson, boundingBox, distanceKm } = require('../lib/geo');
const { fetchStations } = require('../lib/anwb');
const { isOpenNow } = require('../lib/hours');

function parseArgs(argv) {
  const args = { query: '', radius: 5, fuel: null, filter: null, limit: 15, raw: false };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--radius' || arg === '-r') args.radius = Number(argv[++i]);
    else if (arg === '--fuel' || arg === '-f') args.fuel = String(argv[++i] || '').toUpperCase();
    else if (arg === '--filter' || arg === '-s') args.filter = String(argv[++i] || '').toLowerCase();
    else if (arg === '--limit' || arg === '-n') args.limit = Number(argv[++i]);
    else if (arg === '--raw') args.raw = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else positional.push(arg);
  }
  args.query = positional.join(' ').trim();
  return args;
}

function usage() {
  console.log([
    'Usage: node scripts/check-anwb.js "<address/city/postcode>" [options]',
    '',
    'Options:',
    '  -r, --radius <km>      Search radius in km (default: 5)',
    '  -f, --fuel <type>      Fuel filter: EURO95, EURO98, DIESEL, DIESEL_SPECIAL, AUTOGAS, CNG',
    '  -s, --filter <text>    Filter stations by name, address or ANWB id (case-insensitive)',
    '  -n, --limit <count>    Max stations to display (default: 15)',
    '      --raw              Also print raw ANWB JSON for the first matching station',
  ].join('\n'));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.query) {
    usage();
    process.exit(args.help ? 0 : 1);
  }

  console.log(`Geocoding "${args.query}" via PDOK...`);
  const loc = await geocode(args.query);
  if (!loc) {
    console.error('Address not found via PDOK.');
    process.exit(1);
  }
  console.log(`Found: ${loc.label} (${loc.lat.toFixed(5)}, ${loc.lon.toFixed(5)})`);
  console.log(`Fetching ANWB stations within ${args.radius} km${args.fuel ? ` [${args.fuel}]` : ''}...\n`);

  let stations = await fetchStations({
    lat: loc.lat,
    lon: loc.lon,
    radiusKm: args.radius,
    fuelType: args.fuel || undefined,
  });

  if (args.filter) {
    stations = stations.filter(s => (
      `${s.id} ${s.title} ${s.address}`.toLowerCase().includes(args.filter)
    ));
  }

  if (args.fuel) {
    stations = stations
      .filter(s => typeof s.prices[args.fuel] === 'number')
      .sort((a, b) => (a.prices[args.fuel] - b.prices[args.fuel]) || (a.distanceKm - b.distanceKm));
  }

  console.log(`Matching stations: ${stations.length}`);
  if (stations.length === 0) return;

  const shown = stations.slice(0, args.limit);
  for (const s of shown) {
    const open = isOpenNow(s.openingHours, 'Europe/Amsterdam');
    const openLabel = open === true ? 'OPEN' : open === false ? 'CLOSED' : '?';
    const priceList = Object.entries(s.prices)
      .filter(([k]) => !args.fuel || k === args.fuel)
      .map(([k, v]) => `${k}: €${v.toFixed(3)}`)
      .join(' | ');
    console.log(
      `- [${s.id}] ${s.title} (${s.address}) · ${s.distanceKm.toFixed(1)} km · ${openLabel}\n`
      + `  ${priceList || '(no prices)'}`,
    );
  }

  if (args.raw) {
    const target = shown[0];
    const box = boundingBox(target.lat, target.lon, 0.2).map(n => n.toFixed(6)).join(',');
    const url = `https://api.anwb.nl/routing/points-of-interest/v3/all?type-filter=FUEL_STATION&bounding-box-filter=${encodeURIComponent(box)}`;
    const json = await getJson(url);
    const raw = (json.value || []).find(item => item.id === target.id)
      || (json.value || []).sort((a, b) => (
        distanceKm(target.lat, target.lon, a.coordinates.latitude, a.coordinates.longitude)
        - distanceKm(target.lat, target.lon, b.coordinates.latitude, b.coordinates.longitude)
      ))[0];
    console.log('\n--- Raw ANWB JSON (first match) ---');
    console.log(JSON.stringify(raw, null, 2));
  }
}

main().catch(err => {
  console.error('Error:', err.message);
  process.exit(1);
});
