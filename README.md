# MTA Train Dashboard

A real-time NYC subway arrival board built with vanilla HTML/CSS/JS and Node.js.

![Dashboard Screenshot](screenshot.png)

## Features

- Real-time train arrivals from MTA GTFS-RT feeds
- Official MTA line colors and styling
- Headsigns matching Google Maps / official MTA signage
- Service delay indicators
- Auto-refresh every 30 seconds with live countdown
- Station selector with search and borough filtering
- Selections saved to localStorage
- Full-screen departure board design

## Setup

```bash
npm install
node server.js
```

Open http://localhost:3000

## How It Works

- **Backend** (server.js): Fetches MTA GTFS-RT realtime feeds and static GTFS data for headsigns
- **Frontend** (app.js): Renders arrivals, manages station selection, live countdown timer
- **Data**: Only fetches feeds for lines serving your selected stations

## Data Sources

- [MTA GTFS-RT Realtime Feeds](https://api.mta.info/) - Train arrival predictions
- [MTA Static GTFS](http://web.mta.info/developers/data/nyct/subway/google_transit.zip) - Headsigns and schedules
