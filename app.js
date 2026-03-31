// MTA Dashboard App

class MTADashboard {
    constructor() {
        this.stations = [];
        this.selectedStations = [];
        this.currentFilter = 'all';
        this.searchQuery = '';
        this.refreshInterval = null;
        this.countdownInterval = null;
        this.clockInterval = null;
        this.arrivalsData = {};
        this.alerts = [];
        this.REFRESH_RATE = 30000;
        this.COUNTDOWN_RATE = 10000;

        this.init();
    }

    async init() {
        this.loadSavedSelections();
        this.setupEventListeners();
        await this.loadStations();
        this.renderStationList();
        this.renderSelectedTags();

        if (this.selectedStations.length > 0) {
            await Promise.all([
                this.fetchArrivals(),
                this.fetchAlerts()
            ]);
        } else {
            this.hideLoading();
            await this.fetchAlerts();
        }

        this.startAutoRefresh();
        this.startCountdown();
        this.startClock();
    }

    setupEventListeners() {
        document.getElementById('settings-btn').addEventListener('click', () => this.openSettings());
        document.getElementById('close-settings').addEventListener('click', () => this.closeSettings());

        document.getElementById('station-search').addEventListener('input', (e) => {
            this.searchQuery = e.target.value.toLowerCase();
            this.renderStationList();
        });

        document.querySelectorAll('.filter-tab').forEach(tab => {
            tab.addEventListener('click', (e) => {
                document.querySelectorAll('.filter-tab').forEach(t => t.classList.remove('active'));
                e.target.classList.add('active');
                this.currentFilter = e.target.dataset.borough;
                this.renderStationList();
            });
        });

        document.addEventListener('click', (e) => {
            const panel = document.getElementById('settings-panel');
            const btn = document.getElementById('settings-btn');
            if (panel.classList.contains('open') &&
                !panel.contains(e.target) &&
                !btn.contains(e.target)) {
                this.closeSettings();
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                this.closeSettings();
            }
        });
    }

    async loadStations() {
        try {
            const response = await fetch('/api/stations');
            const data = await response.json();
            this.stations = data.stations;
        } catch (error) {
            console.error('Failed to load stations:', error);
            this.stations = [];
        }
    }

    loadSavedSelections() {
        const saved = localStorage.getItem('mta-selected-stations');
        if (saved) {
            try {
                this.selectedStations = JSON.parse(saved);
            } catch (e) {
                this.selectedStations = [];
            }
        }
    }

    saveSelections() {
        localStorage.setItem('mta-selected-stations', JSON.stringify(this.selectedStations));
    }

    openSettings() {
        document.getElementById('settings-panel').classList.add('open');
    }

    closeSettings() {
        document.getElementById('settings-panel').classList.remove('open');
    }

    toggleStation(stationId) {
        const index = this.selectedStations.indexOf(stationId);
        if (index === -1) {
            this.selectedStations.push(stationId);
        } else {
            this.selectedStations.splice(index, 1);
        }
        this.saveSelections();
        this.renderStationList();
        this.renderSelectedTags();
        this.fetchArrivals();
    }

    removeStation(stationId) {
        const index = this.selectedStations.indexOf(stationId);
        if (index !== -1) {
            this.selectedStations.splice(index, 1);
            this.saveSelections();
            this.renderStationList();
            this.renderSelectedTags();
            this.fetchArrivals();
        }
    }

    getFilteredStations() {
        return this.stations.filter(station => {
            const matchesSearch = this.searchQuery === '' ||
                station.name.toLowerCase().includes(this.searchQuery) ||
                station.lines.some(line => line.toLowerCase().includes(this.searchQuery));
            const matchesFilter = this.currentFilter === 'all' ||
                station.borough === this.currentFilter;
            return matchesSearch && matchesFilter;
        });
    }

    renderStationList() {
        const container = document.getElementById('station-list');
        const filtered = this.getFilteredStations();

        container.innerHTML = filtered.map(station => {
            const isSelected = this.selectedStations.includes(station.id);
            return `
                <div class="station-item ${isSelected ? 'selected' : ''}"
                     onclick="app.toggleStation('${station.id}')">
                    <div class="station-item-info">
                        <span class="station-item-name">${station.name}</span>
                        <span class="station-item-borough">${station.borough}</span>
                    </div>
                    <div class="station-item-lines">
                        ${station.lines.map(line => this.renderLineIndicator(line, true)).join('')}
                    </div>
                </div>
            `;
        }).join('');
    }

    renderSelectedTags() {
        const container = document.getElementById('selected-list');

        if (this.selectedStations.length === 0) {
            container.innerHTML = '<span style="color: var(--text-muted)">No stations selected</span>';
            return;
        }

        container.innerHTML = this.selectedStations.map(stationId => {
            const station = this.stations.find(s => s.id === stationId);
            if (!station) return '';
            return `
                <span class="selected-tag">
                    ${station.name}
                    <button onclick="app.removeStation('${stationId}')">&times;</button>
                </span>
            `;
        }).join('');
    }

    renderLineIndicator(line, small = false) {
        const sizeClass = small ? 'small' : '';
        return `<span class="line-indicator line-${line} ${sizeClass}">${line}</span>`;
    }

    async fetchAlerts() {
        try {
            const response = await fetch('/api/alerts');
            const data = await response.json();
            this.alerts = data.alerts || [];
            if (this.selectedStations.length > 0) {
                this.renderDashboard();
            }
        } catch (error) {
            console.error('Failed to fetch alerts:', error);
            this.alerts = [];
        }
    }

    async fetchArrivals() {
        if (this.selectedStations.length === 0) {
            this.arrivalsData = {};
            this.renderDashboard();
            return;
        }

        this.showLoading();

        try {
            const stationIds = this.selectedStations.join(',');
            const response = await fetch(`/api/arrivals?stations=${stationIds}`);
            const data = await response.json();
            this.arrivalsData = data.arrivals;
            this.renderDashboard();
        } catch (error) {
            console.error('Failed to fetch arrivals:', error);
        } finally {
            this.hideLoading();
        }
    }

    calculateMinutes(arrivalTime) {
        const now = Math.floor(Date.now() / 1000);
        const minutes = Math.round((arrivalTime - now) / 60);
        return Math.max(0, minutes);
    }

    getSignageForLine(line, direction) {
        // MTA headsigns - exactly as shown on trains and Google Maps
        // Format: { direction: [Direction Label, Terminal] }
        const signage = {
            '1': {
                north: ['Uptown & The Bronx', 'Van Cortlandt Park-242 St'],
                south: ['Downtown', 'South Ferry']
            },
            '2': {
                north: ['Uptown & The Bronx', 'Wakefield-241 St'],
                south: ['Downtown & Brooklyn', 'Flatbush Av-Brooklyn College']
            },
            '3': {
                north: ['Uptown', 'Harlem-148 St'],
                south: ['Downtown & Brooklyn', 'New Lots Av']
            },
            '4': {
                north: ['Uptown & The Bronx', 'Woodlawn'],
                south: ['Downtown & Brooklyn', 'Crown Hts-Utica Av']
            },
            '5': {
                north: ['Uptown & The Bronx', 'Eastchester-Dyre Av'],
                south: ['Downtown & Brooklyn', 'Flatbush Av-Brooklyn College']
            },
            '6': {
                north: ['Uptown & The Bronx', 'Pelham Bay Park'],
                south: ['Downtown', 'Brooklyn Bridge-City Hall']
            },
            '7': {
                north: ['Flushing', 'Flushing-Main St'],
                south: ['Manhattan', '34 St-Hudson Yards']
            },
            'A': {
                north: ['Uptown & The Bronx', 'Inwood-207 St'],
                south: ['Downtown & Brooklyn', 'Far Rockaway / Ozone Park']
            },
            'C': {
                north: ['Uptown & The Bronx', '168 St'],
                south: ['Downtown & Brooklyn', 'Euclid Av']
            },
            'E': {
                north: ['Queens', 'Jamaica Center'],
                south: ['Downtown', 'World Trade Center']
            },
            'B': {
                north: ['Uptown & The Bronx', 'Bedford Park Blvd'],
                south: ['Brooklyn', 'Brighton Beach']
            },
            'D': {
                north: ['Uptown & The Bronx', 'Norwood-205 St'],
                south: ['Brooklyn', 'Coney Island-Stillwell Av']
            },
            'F': {
                north: ['Manhattan & Queens', 'Jamaica-179 St'],
                south: ['Brooklyn', 'Coney Island-Stillwell Av']
            },
            'M': {
                north: ['Manhattan & Queens', 'Forest Hills-71 Av'],
                south: ['Brooklyn', 'Middle Village-Metropolitan Av']
            },
            'G': {
                north: ['Manhattan & Queens', 'Court Sq'],
                south: ['Brooklyn', 'Church Av']
            },
            'J': {
                north: ['Manhattan', 'Broad St'],
                south: ['Queens', 'Jamaica Center']
            },
            'Z': {
                north: ['Manhattan', 'Broad St'],
                south: ['Queens', 'Jamaica Center']
            },
            'L': {
                north: ['Manhattan', '8 Av-14 St'],
                south: ['Brooklyn', 'Canarsie-Rockaway Pkwy']
            },
            'N': {
                north: ['Queens', 'Astoria-Ditmars Blvd'],
                south: ['Brooklyn', 'Coney Island-Stillwell Av']
            },
            'Q': {
                north: ['Manhattan', '96 St-2nd Av'],
                south: ['Brooklyn', 'Coney Island-Stillwell Av']
            },
            'R': {
                north: ['Queens', 'Forest Hills-71 Av'],
                south: ['Brooklyn', 'Bay Ridge-95 St']
            },
            'W': {
                north: ['Queens', 'Astoria-Ditmars Blvd'],
                south: ['Manhattan', 'Whitehall St-South Ferry']
            },
            'S': {
                north: ['', 'Times Sq-42 St'],
                south: ['', 'Grand Central-42 St']
            },
            'SI': {
                north: ['', 'St George'],
                south: ['', 'Tottenville']
            }
        };
        const s = signage[line];
        if (!s) {
            return {
                direction: direction === 'north' ? 'Northbound' : 'Southbound',
                terminal: ''
            };
        }
        const data = direction === 'north' ? s.north : s.south;
        return { direction: data[0], terminal: data[1] };
    }

    renderDashboard() {
        const container = document.getElementById('dashboard');
        const noStations = document.getElementById('no-stations');

        if (this.selectedStations.length === 0) {
            noStations.style.display = 'flex';
            container.querySelectorAll('.station-card').forEach(card => card.remove());
            document.querySelector('.station-header')?.remove();
            return;
        }

        noStations.style.display = 'none';

        // Build HTML for each station
        const html = this.selectedStations.map(stationId => {
            const station = this.stations.find(s => s.id === stationId);
            if (!station) return '';

            const stationArrivals = this.arrivalsData[stationId] || { north: [], south: [] };

            // Combine and sort all arrivals
            const allArrivals = [
                ...stationArrivals.north.map(a => ({ ...a, direction: 'north' })),
                ...stationArrivals.south.map(a => ({ ...a, direction: 'south' }))
            ].sort((a, b) => a.arrivalTime - b.arrivalTime).slice(0, 8);

            return `
                <div class="station-card" data-station="${stationId}">
                    <div class="station-header">
                        <div class="station-info">
                            <h2>${station.name}</h2>
                            <div class="feed-status">
                                <span class="dot"></span>
                                <span>Realtime Feed Active</span>
                            </div>
                        </div>
                        <div class="clock" id="clock-${stationId}">
                            ${this.getCurrentTime()}
                        </div>
                    </div>
                    <div class="arrivals-list" data-station="${stationId}">
                        ${this.renderArrivalsList(allArrivals)}
                    </div>
                </div>
            `;
        }).join('');

        container.querySelectorAll('.station-card').forEach(card => card.remove());
        container.insertAdjacentHTML('beforeend', html);
    }

    formatScheduledTime(timestamp) {
        const date = new Date(timestamp * 1000);
        let hours = date.getHours();
        const ampm = hours >= 12 ? 'PM' : 'AM';
        hours = hours % 12;
        hours = hours ? hours : 12;
        const minutes = date.getMinutes().toString().padStart(2, '0');
        return `${hours}:${minutes} ${ampm}`;
    }

    renderArrivalsList(arrivals) {
        if (!arrivals || arrivals.length === 0) {
            return '<div class="no-trains">No trains scheduled</div>';
        }

        return arrivals.map(arrival => {
            const minutes = this.calculateMinutes(arrival.arrivalTime);
            const isArriving = minutes <= 1;
            const scheduledTime = this.formatScheduledTime(arrival.arrivalTime);

            // Get direction label from hardcoded signage (platform signs like "Manhattan & Queens")
            const signage = this.getSignageForLine(arrival.line, arrival.direction);

            // Use headsign from API (static GTFS data) for terminal, fallback to hardcoded
            const terminal = arrival.headsign || signage.terminal;

            const hasDelay = this.alerts.some(alert =>
                alert.severity === 'delay' && alert.affectedLines.includes(arrival.line)
            );

            return `
                <div class="arrival-row" data-arrival="${arrival.arrivalTime}">
                    ${this.renderLineIndicator(arrival.line)}
                    <div class="arrival-destination">
                        <div class="arrival-direction">
                            ${signage.direction}
                            ${hasDelay ? '<span class="delay-indicator">Delays</span>' : ''}
                        </div>
                        <div class="arrival-terminal">${terminal}</div>
                    </div>
                    <div class="arrival-time-container">
                        <span class="arrival-time ${isArriving ? 'arriving' : ''}">${isArriving ? 'Now' : minutes}</span>
                        ${!isArriving ? '<span class="arrival-unit">min</span>' : ''}
                        <span class="arrival-scheduled">${scheduledTime}</span>
                    </div>
                </div>
            `;
        }).join('');
    }

    getCurrentTime() {
        const now = new Date();
        let hours = now.getHours();
        const ampm = hours >= 12 ? 'PM' : 'AM';
        hours = hours % 12;
        hours = hours ? hours : 12; // 0 should be 12
        const minutes = now.getMinutes().toString().padStart(2, '0');
        const seconds = now.getSeconds().toString().padStart(2, '0');
        return `${hours}:${minutes}<span class="seconds">:${seconds} ${ampm}</span>`;
    }

    updateClock() {
        this.selectedStations.forEach(stationId => {
            const clockEl = document.getElementById(`clock-${stationId}`);
            if (clockEl) {
                clockEl.innerHTML = this.getCurrentTime();
            }
        });
    }

    updateCountdown() {
        // Update all arrival times
        document.querySelectorAll('.arrival-row').forEach(row => {
            const arrivalTime = parseInt(row.dataset.arrival);
            if (!arrivalTime) return;

            const minutes = this.calculateMinutes(arrivalTime);
            const timeEl = row.querySelector('.arrival-time');
            const unitEl = row.querySelector('.arrival-unit');

            if (minutes <= 0) {
                // Remove this arrival
                row.remove();
            } else if (minutes <= 1) {
                timeEl.textContent = 'Now';
                timeEl.classList.add('arriving');
                if (unitEl) unitEl.style.display = 'none';
            } else {
                timeEl.textContent = minutes;
                timeEl.classList.remove('arriving');
                if (unitEl) unitEl.style.display = '';
            }
        });
    }

    showLoading() {
        if (document.querySelectorAll('.station-card').length === 0) {
            document.getElementById('loading').classList.add('visible');
        }
    }

    hideLoading() {
        document.getElementById('loading').classList.remove('visible');
    }

    startAutoRefresh() {
        if (this.refreshInterval) clearInterval(this.refreshInterval);
        this.refreshInterval = setInterval(() => {
            this.fetchArrivals();
            this.fetchAlerts();
        }, this.REFRESH_RATE);
    }

    startCountdown() {
        if (this.countdownInterval) clearInterval(this.countdownInterval);
        this.countdownInterval = setInterval(() => {
            this.updateCountdown();
        }, this.COUNTDOWN_RATE);
    }

    startClock() {
        if (this.clockInterval) clearInterval(this.clockInterval);
        this.clockInterval = setInterval(() => {
            this.updateClock();
        }, 1000);
    }

    stopAll() {
        if (this.refreshInterval) clearInterval(this.refreshInterval);
        if (this.countdownInterval) clearInterval(this.countdownInterval);
        if (this.clockInterval) clearInterval(this.clockInterval);
    }
}

// Initialize app
const app = new MTADashboard();
