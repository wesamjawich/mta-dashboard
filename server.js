const express = require('express');
const fetch = require('node-fetch');
const GtfsRealtimeBindings = require('gtfs-realtime-bindings');
const path = require('path');
const AdmZip = require('adm-zip');
const fs = require('fs');

const app = express();
const PORT = 3000;

// Serve static files
app.use(express.static(path.join(__dirname)));

// MTA GTFS-RT feed URLs (grouped by line)
const MTA_FEEDS = {
  'ace': 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-ace',
  'bdfm': 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-bdfm',
  'g': 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-g',
  'jz': 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-jz',
  'nqrw': 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-nqrw',
  'l': 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-l',
  '1234567': 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs',
  'si': 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/nyct%2Fgtfs-si'
};

// Map lines to their feed
const LINE_TO_FEED = {
  'A': 'ace', 'C': 'ace', 'E': 'ace',
  'B': 'bdfm', 'D': 'bdfm', 'F': 'bdfm', 'M': 'bdfm',
  'G': 'g',
  'J': 'jz', 'Z': 'jz',
  'N': 'nqrw', 'Q': 'nqrw', 'R': 'nqrw', 'W': 'nqrw',
  'L': 'l',
  '1': '1234567', '2': '1234567', '3': '1234567',
  '4': '1234567', '5': '1234567', '6': '1234567', '7': '1234567',
  'S': '1234567', // Shuttle
  'SI': 'si' // Staten Island Railway
};

// Cache for feed data (refresh every 30 seconds)
let feedCache = {};
let lastFetchTime = 0;
const CACHE_DURATION = 30000; // 30 seconds

// Cache for alerts
let alertsCache = [];
let lastAlertsFetchTime = 0;
const ALERTS_CACHE_DURATION = 60000; // 1 minute

// MTA Service Alerts feed
const ALERTS_FEED_URL = 'https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/camsys%2Fsubway-alerts';

// Static GTFS data for headsigns
const GTFS_STATIC_URL = 'http://web.mta.info/developers/data/nyct/subway/google_transit.zip';
const HEADSIGNS_CACHE_FILE = path.join(__dirname, 'headsigns-cache.json');
let tripHeadsigns = {}; // trip_id -> headsign
const GTFS_CACHE_DURATION = 24 * 60 * 60 * 1000; // 24 hours

async function fetchStaticGTFS() {
  // Try to load from disk cache first
  if (Object.keys(tripHeadsigns).length === 0) {
    try {
      if (fs.existsSync(HEADSIGNS_CACHE_FILE)) {
        const cached = JSON.parse(fs.readFileSync(HEADSIGNS_CACHE_FILE, 'utf8'));
        const cacheAge = Date.now() - cached.timestamp;

        if (cacheAge < GTFS_CACHE_DURATION) {
          tripHeadsigns = cached.headsigns;
          console.log(`Loaded ${Object.keys(tripHeadsigns).length} headsigns from cache (${Math.round(cacheAge / 3600000)}h old)`);
          return tripHeadsigns;
        }
      }
    } catch (e) {
      // Cache read failed, will fetch fresh
    }
  } else {
    // Already in memory
    return tripHeadsigns;
  }

  console.log('Fetching static GTFS data for headsigns...');

  try {
    const response = await fetch(GTFS_STATIC_URL);
    if (!response.ok) {
      console.error(`Failed to fetch static GTFS: ${response.status}`);
      return tripHeadsigns;
    }

    const buffer = await response.buffer();
    const zip = new AdmZip(buffer);

    // Extract trips.txt
    const tripsEntry = zip.getEntry('trips.txt');
    if (!tripsEntry) {
      console.error('trips.txt not found in GTFS zip');
      return tripHeadsigns;
    }

    const tripsContent = tripsEntry.getData().toString('utf8');
    const lines = tripsContent.split('\n');
    const headers = lines[0].split(',').map(h => h.trim().replace(/"/g, ''));

    const tripIdIndex = headers.indexOf('trip_id');
    const headsignIndex = headers.indexOf('trip_headsign');

    if (tripIdIndex === -1 || headsignIndex === -1) {
      console.error('Required columns not found in trips.txt');
      return tripHeadsigns;
    }

    const newHeadsigns = {};
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      // Parse CSV (handling quoted fields)
      const fields = parseCSVLine(line);
      if (fields.length > Math.max(tripIdIndex, headsignIndex)) {
        const tripId = fields[tripIdIndex];
        const headsign = fields[headsignIndex];
        if (tripId && headsign) {
          newHeadsigns[tripId] = headsign;
        }
      }
    }

    tripHeadsigns = newHeadsigns;
    console.log(`Loaded ${Object.keys(tripHeadsigns).length} trip headsigns from MTA`);

    // Save to disk cache
    try {
      fs.writeFileSync(HEADSIGNS_CACHE_FILE, JSON.stringify({
        timestamp: Date.now(),
        headsigns: tripHeadsigns
      }));
      console.log('Headsigns cached to disk');
    } catch (e) {
      console.error('Failed to cache headsigns:', e.message);
    }

    return tripHeadsigns;
  } catch (error) {
    console.error('Error fetching static GTFS:', error.message);
    return tripHeadsigns;
  }
}

// Simple CSV line parser that handles quoted fields
function parseCSVLine(line) {
  const fields = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === ',' && !inQuotes) {
      fields.push(field.trim());
      field = '';
    } else {
      field += char;
    }
  }
  fields.push(field.trim());

  return fields;
}

async function fetchFeed(feedKey) {
  const url = MTA_FEEDS[feedKey];
  try {
    const response = await fetch(url, {
      headers: {
        'Accept': 'application/x-google-protobuf'
      }
    });

    if (!response.ok) {
      console.error(`Failed to fetch ${feedKey}: ${response.status}`);
      return null;
    }

    const buffer = await response.buffer();
    const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buffer);
    return feed;
  } catch (error) {
    console.error(`Error fetching ${feedKey}:`, error.message);
    return null;
  }
}

async function fetchAllFeeds() {
  const now = Date.now();

  // Return cached data if still fresh
  if (now - lastFetchTime < CACHE_DURATION && Object.keys(feedCache).length > 0) {
    return feedCache;
  }

  console.log('Fetching fresh MTA data...');

  const feedPromises = Object.entries(MTA_FEEDS).map(async ([key, url]) => {
    const feed = await fetchFeed(key);
    return [key, feed];
  });

  const results = await Promise.all(feedPromises);
  feedCache = Object.fromEntries(results.filter(([key, feed]) => feed !== null));
  lastFetchTime = now;

  return feedCache;
}

// Load station data for terminal lookups
const stationsData = require('./stations.json');
const stationNameMap = {};
stationsData.stations.forEach(s => {
  stationNameMap[s.id] = s.name;
});

// MTA platform signage labels by route and direction
// These match what's actually displayed on station signs
const ROUTE_SIGNAGE = {
  '1': { north: 'Uptown & The Bronx', south: 'Downtown & South Ferry' },
  '2': { north: 'Uptown & The Bronx', south: 'Downtown & Brooklyn' },
  '3': { north: 'Uptown & Harlem', south: 'Downtown & Brooklyn' },
  '4': { north: 'Uptown & The Bronx', south: 'Downtown & Brooklyn' },
  '5': { north: 'Uptown & The Bronx', south: 'Downtown & Brooklyn' },
  '6': { north: 'Uptown & The Bronx', south: 'Downtown & Brooklyn Bridge' },
  '7': { north: 'Flushing - Main St', south: '34 St - Hudson Yards' },
  'A': { north: 'Uptown & The Bronx', south: 'Downtown & Brooklyn' },
  'C': { north: 'Uptown & The Bronx', south: 'Downtown & Brooklyn' },
  'E': { north: 'Queens - Jamaica Center', south: 'World Trade Center' },
  'B': { north: 'Uptown & The Bronx', south: 'Brighton Beach & Coney Island' },
  'D': { north: 'Uptown & The Bronx', south: 'Brighton Beach & Coney Island' },
  'F': { north: 'Manhattan & Queens', south: 'Coney Island' },
  'M': { north: 'Manhattan & Queens', south: 'Middle Village' },
  'G': { north: 'Manhattan & Queens', south: 'Church Av' },
  'J': { north: 'Manhattan', south: 'Queens - Jamaica Center' },
  'Z': { north: 'Manhattan', south: 'Queens - Jamaica Center' },
  'L': { north: '8 Av', south: 'Canarsie - Rockaway Pkwy' },
  'N': { north: 'Manhattan & Queens', south: 'Coney Island' },
  'Q': { north: 'Manhattan & 2nd Av', south: 'Coney Island' },
  'R': { north: 'Manhattan & Queens', south: 'Bay Ridge - 95 St' },
  'W': { north: 'Manhattan & Queens', south: 'Whitehall St' },
  'S': { north: 'Times Sq', south: 'Grand Central' },
  'SI': { north: 'St George', south: 'Tottenville' }
};

function getSignageLabel(routeId, direction) {
  const signage = ROUTE_SIGNAGE[routeId];
  if (!signage) return direction === 'north' ? 'Northbound' : 'Southbound';
  return direction === 'north' ? signage.north : signage.south;
}

// Extract arrivals from feed data for specific stations
function getArrivalsForStations(feeds, stationIds, headsigns) {
  const arrivals = {};
  const now = Math.floor(Date.now() / 1000);

  for (const stationId of stationIds) {
    arrivals[stationId] = { north: [], south: [] };
  }

  for (const [feedKey, feed] of Object.entries(feeds)) {
    if (!feed || !feed.entity) continue;

    for (const entity of feed.entity) {
      if (!entity.tripUpdate) continue;

      const tripUpdate = entity.tripUpdate;
      const routeId = tripUpdate.trip?.routeId || '';
      const tripId = tripUpdate.trip?.tripId || '';

      if (!tripUpdate.stopTimeUpdate || tripUpdate.stopTimeUpdate.length === 0) continue;

      // Get headsign from static GTFS data
      let headsign = headsigns[tripId] || '';

      // If no exact match, try matching by the base trip pattern
      // MTA trip IDs often have date prefixes that change
      if (!headsign && tripId) {
        // Try to find a matching headsign by route and direction pattern
        const tripSuffix = tripId.split('_').slice(-1)[0]; // Get the last part after underscore
        for (const [staticTripId, staticHeadsign] of Object.entries(headsigns)) {
          if (staticTripId.includes(routeId) && staticTripId.endsWith(tripSuffix)) {
            headsign = staticHeadsign;
            break;
          }
        }
      }

      // Fallback: get terminal name from last stop
      const lastStop = tripUpdate.stopTimeUpdate[tripUpdate.stopTimeUpdate.length - 1];
      const terminalId = lastStop?.stopId?.slice(0, -1) || '';
      const terminalName = stationNameMap[terminalId] || terminalId;

      if (!headsign) {
        headsign = terminalName;
      }

      for (const stopTime of tripUpdate.stopTimeUpdate) {
        const stopId = stopTime.stopId || '';
        // Station IDs end with N (northbound) or S (southbound)
        const baseStationId = stopId.slice(0, -1);
        const direction = stopId.slice(-1);

        if (!stationIds.includes(baseStationId)) continue;

        const arrivalTime = stopTime.arrival?.time?.low || stopTime.departure?.time?.low;
        if (!arrivalTime || arrivalTime < now) continue;

        const minutesAway = Math.round((arrivalTime - now) / 60);
        if (minutesAway > 60) continue; // Skip trains more than 60 min away

        const directionKey = direction === 'N' ? 'north' : 'south';

        arrivals[baseStationId][directionKey].push({
          line: routeId,
          minutes: minutesAway,
          arrivalTime: arrivalTime,
          headsign: headsign
        });
      }
    }
  }

  // Sort by arrival time and limit to 5 per direction
  for (const stationId of stationIds) {
    arrivals[stationId].north.sort((a, b) => a.minutes - b.minutes);
    arrivals[stationId].south.sort((a, b) => a.minutes - b.minutes);
    arrivals[stationId].north = arrivals[stationId].north.slice(0, 5);
    arrivals[stationId].south = arrivals[stationId].south.slice(0, 5);
  }

  // Get signage labels based on routes serving this station
  for (const stationId of stationIds) {
    const northRoutes = [...new Set(arrivals[stationId].north.map(a => a.line))];
    const southRoutes = [...new Set(arrivals[stationId].south.map(a => a.line))];

    // Get unique signage labels for all routes
    const northLabels = [...new Set(northRoutes.map(r => getSignageLabel(r, 'north')))];
    const southLabels = [...new Set(southRoutes.map(r => getSignageLabel(r, 'south')))];

    arrivals[stationId].northLabel = northLabels.join(' / ') || 'Northbound';
    arrivals[stationId].southLabel = southLabels.join(' / ') || 'Southbound';
  }

  return arrivals;
}

// Get the feeds needed for specific stations
function getFeedsForStations(stationIds) {
  const neededFeeds = new Set();

  for (const stationId of stationIds) {
    const station = stationsData.stations.find(s => s.id === stationId);
    if (station && station.lines) {
      for (const line of station.lines) {
        const feedKey = LINE_TO_FEED[line];
        if (feedKey) {
          neededFeeds.add(feedKey);
        }
      }
    }
  }

  return [...neededFeeds];
}

// Fetch only specific feeds
async function fetchSpecificFeeds(feedKeys) {
  const now = Date.now();
  const results = {};

  const feedPromises = feedKeys.map(async (key) => {
    // Use cached feed if fresh
    if (feedCache[key] && now - lastFetchTime < CACHE_DURATION) {
      return [key, feedCache[key]];
    }
    const feed = await fetchFeed(key);
    if (feed) {
      feedCache[key] = feed;
    }
    return [key, feed];
  });

  const fetchedFeeds = await Promise.all(feedPromises);
  for (const [key, feed] of fetchedFeeds) {
    if (feed) {
      results[key] = feed;
    }
  }

  lastFetchTime = now;
  return results;
}

// API endpoint to get arrivals
app.get('/api/arrivals', async (req, res) => {
  const stationIds = req.query.stations ? req.query.stations.split(',') : [];

  if (stationIds.length === 0) {
    return res.json({ arrivals: {}, timestamp: Date.now() });
  }

  try {
    // Only fetch feeds needed for the selected stations
    const neededFeeds = getFeedsForStations(stationIds);
    console.log(`Fetching ${neededFeeds.length} feeds: ${neededFeeds.join(', ')}`);

    const [feeds, headsigns] = await Promise.all([
      fetchSpecificFeeds(neededFeeds),
      fetchStaticGTFS()
    ]);
    const arrivals = getArrivalsForStations(feeds, stationIds, headsigns);

    res.json({
      arrivals,
      timestamp: Date.now()
    });
  } catch (error) {
    console.error('Error getting arrivals:', error);
    res.status(500).json({ error: 'Failed to fetch arrivals' });
  }
});

// API endpoint to get station list
app.get('/api/stations', (req, res) => {
  const stations = require('./stations.json');
  res.json(stations);
});

// Fetch service alerts
async function fetchAlerts() {
  const now = Date.now();

  // Return cached data if still fresh
  if (now - lastAlertsFetchTime < ALERTS_CACHE_DURATION && alertsCache.length > 0) {
    return alertsCache;
  }

  console.log('Fetching service alerts...');

  try {
    const response = await fetch(ALERTS_FEED_URL, {
      headers: {
        'Accept': 'application/x-google-protobuf'
      }
    });

    if (!response.ok) {
      console.error(`Failed to fetch alerts: ${response.status}`);
      return alertsCache; // Return cached data on error
    }

    const buffer = await response.buffer();
    const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buffer);

    const alerts = [];

    for (const entity of feed.entity || []) {
      if (!entity.alert) continue;

      const alert = entity.alert;

      // Extract affected lines
      const affectedLines = [];
      for (const informedEntity of alert.informedEntity || []) {
        if (informedEntity.routeId) {
          affectedLines.push(informedEntity.routeId);
        }
      }

      if (affectedLines.length === 0) continue;

      // Get header text
      let header = '';
      if (alert.headerText?.translation) {
        for (const trans of alert.headerText.translation) {
          if (trans.language === 'en' || !trans.language) {
            header = trans.text || '';
            break;
          }
        }
      }

      // Get description text
      let description = '';
      if (alert.descriptionText?.translation) {
        for (const trans of alert.descriptionText.translation) {
          if (trans.language === 'en' || !trans.language) {
            description = trans.text || '';
            break;
          }
        }
      }

      // Determine severity based on effect or keywords
      let severity = 'info';
      const effect = alert.effect;
      const headerLower = header.toLowerCase();

      if (effect === 4 || effect === 6 || effect === 7) { // NO_SERVICE, SIGNIFICANT_DELAYS, DETOUR
        severity = 'delay';
      } else if (headerLower.includes('delay') || headerLower.includes('suspended')) {
        severity = 'delay';
      } else if (headerLower.includes('planned work') || headerLower.includes('service change')) {
        severity = 'planned';
      }

      // Skip very old alerts or ones without useful info
      if (!header) continue;

      alerts.push({
        id: entity.id,
        affectedLines: [...new Set(affectedLines)], // Remove duplicates
        header: header.substring(0, 200), // Limit length
        description: description.substring(0, 500),
        severity
      });
    }

    // Sort: delays first, then planned work, then info
    alerts.sort((a, b) => {
      const order = { delay: 0, planned: 1, info: 2 };
      return (order[a.severity] || 2) - (order[b.severity] || 2);
    });

    alertsCache = alerts;
    lastAlertsFetchTime = now;

    return alerts;
  } catch (error) {
    console.error('Error fetching alerts:', error.message);
    return alertsCache; // Return cached data on error
  }
}

// API endpoint to get service alerts
app.get('/api/alerts', async (req, res) => {
  try {
    const alerts = await fetchAlerts();
    res.json({ alerts, timestamp: Date.now() });
  } catch (error) {
    console.error('Error getting alerts:', error);
    res.status(500).json({ error: 'Failed to fetch alerts', alerts: [] });
  }
});

app.listen(PORT, () => {
  console.log(`MTA Dashboard running at http://localhost:${PORT}`);
});
