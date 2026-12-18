'use strict';

const Homey = require('homey');

const DEFAULT_INTERVAL = 60;
const MAX_LOG = 100;

module.exports = class FuelPricesApp extends Homey.App {

  async onInit() {
    this.log(`Tankradar v${this.manifest.version} started`);
    this.refreshLog = [];
    this.homey.settings.on('set', key => {
      if (key === 'defaultInterval') this.rescheduleDevices();
      if (key === 'debugLogging') {
        this.log(`Debug logging ${this.isDebugEnabled() ? 'enabled' : 'disabled'}`);
      }
    });
    this.registerWidgets();
  }

  isDebugEnabled() {
    return this.homey.settings.get('debugLogging') === true;
  }

  debugLog(...args) {
    if (this.isDebugEnabled()) {
      this.log('[DEBUG]', ...args);
    }
  }

  registerWidgets() {
    if (!this.homey.dashboards) return;

    const areaOptions = async query => {
      const q = (query || '').toLowerCase();
      return this.getDriverDevices('area')
        .map(d => ({
          id: d.getId(),
          name: d.getName(),
          description: `${d.getSetting('address') || ''} (${d.getSetting('radius')} km)`.trim(),
        }))
        .filter(item => item.name.toLowerCase().includes(q) || item.description.toLowerCase().includes(q));
    };

    const stationOptions = async query => {
      const q = (query || '').toLowerCase();
      return this.getDriverDevices('station')
        .map(d => ({
          id: d.getId(),
          name: d.getName(),
          description: d.getSetting('address') || '',
        }))
        .filter(item => item.name.toLowerCase().includes(q) || item.description.toLowerCase().includes(q));
    };

    const allOptions = async query => [
      ...(await areaOptions(query)),
      ...(await stationOptions(query)),
    ];

    const bind = (widgetId, settingId, listener) => {
      try {
        this.homey.dashboards.getWidget(widgetId).registerSettingAutocompleteListener(settingId, listener);
      } catch (err) {
        this.error(`Failed to register widget ${widgetId}.${settingId}:`, err.message);
      }
    };

    bind('cheapest-stations', 'device', areaOptions);
    bind('fuel-gauge', 'device', areaOptions);
    bind('tank-cost', 'device', areaOptions);
    bind('price-chart', 'device', areaOptions);
    bind('station-board', 'device', stationOptions);
    bind('single-price', 'device', allOptions);
    bind('compare-prices', 'device_a', allOptions);
    bind('compare-prices', 'device_b', allOptions);
  }

  getDriverDevices(driverId) {
    try {
      return this.homey.drivers.getDriver(driverId).getDevices();
    } catch (err) {
      return [];
    }
  }

  getAllDevices() {
    return [
      ...this.getDriverDevices('area').map(device => ({ driver: 'area', device })),
      ...this.getDriverDevices('station').map(device => ({ driver: 'station', device })),
    ];
  }

  findDevice(driverId, deviceId) {
    const devices = this.getDriverDevices(driverId);
    if (devices.length === 0) return null;
    if (!deviceId) return devices[0];
    return devices.find(d => d.getId() === deviceId || d.getData().id === deviceId) || devices[0];
  }

  findAnyDevice(deviceId, excludeId = null) {
    const all = this.getAllDevices();
    if (all.length === 0) return null;
    if (deviceId) {
      const exact = all.find(e => e.device.getId() === deviceId || e.device.getData().id === deviceId);
      if (exact) return exact;
    }
    if (excludeId) {
      return all.find(e => e.device.getId() !== excludeId) || null;
    }
    return all[0];
  }

  notifyWidgets(payload) {
    this.homey.api.realtime('fuel_prices_updated', payload).catch(() => {});
  }

  getAreaWidgetData({ deviceId, count, sort } = {}) {
    const device = this.findDevice('area', deviceId);
    if (!device) return { empty: true };
    return { empty: false, ...device.getWidgetData({ count, sort }) };
  }

  getStationWidgetData({ deviceId } = {}) {
    const device = this.findDevice('station', deviceId);
    if (!device) return { empty: true };
    return { empty: false, ...device.getWidgetData() };
  }

  extractSinglePrice(entry, fuel = 'auto') {
    if (!entry) return null;
    if (entry.driver === 'area') {
      const data = entry.device.getWidgetData({ count: 1, sort: 'price' });
      const top = data.stations[0] || null;
      return {
        kind: 'area',
        deviceId: data.deviceId,
        name: data.name,
        fuelType: data.fuelType,
        fuelLabel: data.fuelLabel,
        price: data.lowestPrice,
        averagePrice: data.averagePrice,
        station: data.cheapestStation,
        distanceKm: data.cheapestDistance,
        address: data.address,
        open: top ? top.open : null,
        changeDay: data.changeDay,
        changeWeek: data.changeWeek,
        history: data.history,
        lastUpdate: data.lastUpdate,
      };
    }

    const data = entry.device.getWidgetData();
    const chosen = (fuel && fuel !== 'auto'
      ? data.fuels.find(f => f.type === fuel)
      : null) || data.fuels[0] || null;
    return {
      kind: 'station',
      deviceId: data.deviceId,
      name: data.name,
      fuelType: chosen ? chosen.type : '',
      fuelLabel: chosen ? chosen.label : '',
      price: chosen ? chosen.price : null,
      averagePrice: null,
      station: data.address,
      distanceKm: null,
      address: data.address,
      open: data.open,
      changeDay: null,
      changeWeek: null,
      history: [],
      lastUpdate: data.lastUpdate,
    };
  }

  getSinglePriceWidgetData({ deviceId, fuel = 'auto' } = {}) {
    const entry = this.findAnyDevice(deviceId);
    if (!entry) return { empty: true };
    return { empty: false, ...this.extractSinglePrice(entry, fuel) };
  }

  getCompareWidgetData({ deviceIdA, deviceIdB, fuel = 'auto' } = {}) {
    const entryA = this.findAnyDevice(deviceIdA);
    if (!entryA) return { empty: true, needTwo: false };
    const entryB = this.findAnyDevice(deviceIdB, entryA.device.getId());
    if (!entryB) return { empty: false, needTwo: true, a: this.extractSinglePrice(entryA, fuel) };
    return {
      empty: false,
      needTwo: false,
      a: this.extractSinglePrice(entryA, fuel),
      b: this.extractSinglePrice(entryB, fuel),
    };
  }

  getOverviewWidgetData({ filter = 'all' } = {}) {
    const areas = (filter === 'all' || filter === 'area')
      ? this.getDriverDevices('area').map(d => {
        const data = d.getWidgetData({ count: 1, sort: 'price' });
        return {
          deviceId: data.deviceId,
          name: data.name,
          fuelType: data.fuelType,
          fuelLabel: data.fuelLabel,
          lowestPrice: data.lowestPrice,
          changeDay: data.changeDay,
          cheapestStation: data.cheapestStation,
          cheapestDistance: data.cheapestDistance,
          lastUpdate: data.lastUpdate,
        };
      })
      : [];

    const stations = (filter === 'all' || filter === 'station')
      ? this.getDriverDevices('station').map(d => {
        const data = d.getWidgetData();
        return {
          deviceId: data.deviceId,
          name: data.name,
          address: data.address,
          open: data.open,
          primaryFuel: data.fuels[0] || null,
          fuelCount: data.fuels.length,
          lastUpdate: data.lastUpdate,
        };
      })
      : [];

    return {
      empty: areas.length === 0 && stations.length === 0,
      areas,
      stations,
    };
  }

  async refreshWidgetDevice({ driver, deviceId, deviceIds, filter } = {}) {
    if (Array.isArray(deviceIds) && deviceIds.length > 0) {
      const seen = new Set();
      const targets = [];
      deviceIds.forEach(id => {
        const entry = this.findAnyDevice(id);
        if (entry && !seen.has(entry.device.getId())) {
          seen.add(entry.device.getId());
          targets.push(entry.device);
        }
      });
      await Promise.all(targets.map(d => d.refresh()));
      return;
    }
    if (driver === 'any') {
      const entry = this.findAnyDevice(deviceId);
      if (entry) await entry.device.refresh();
      return;
    }
    if (driver === 'area' || driver === 'station') {
      const device = this.findDevice(driver, deviceId);
      if (device) await device.refresh();
      return;
    }
    const targets = [];
    if (!filter || filter === 'all' || filter === 'area') targets.push(...this.getDriverDevices('area'));
    if (!filter || filter === 'all' || filter === 'station') targets.push(...this.getDriverDevices('station'));
    await Promise.all(targets.map(d => d.refresh()));
  }

  getDefaultInterval() {
    const value = Number(this.homey.settings.get('defaultInterval'));
    return Number.isFinite(value) && value >= 5 && value <= 1440 ? Math.round(value) : DEFAULT_INTERVAL;
  }

  // A device interval of 0 (or empty) means "follow the app default".
  effectiveInterval(deviceInterval) {
    const value = Number(deviceInterval);
    return Number.isFinite(value) && value >= 5 && value <= 1440 ? Math.round(value) : this.getDefaultInterval();
  }

  rescheduleDevices() {
    Object.values(this.homey.drivers.getDrivers()).forEach(driver => {
      driver.getDevices().forEach(device => device.reschedule());
    });
  }

  // One line per refresh, newest last; kept in memory to avoid flash wear.
  // Also written to app stdout/stderr so Homey Diagnostics Reports include refresh history.
  logRefresh({ device, ok, ms, detail }) {
    if (!this.refreshLog) this.refreshLog = [];
    this.refreshLog.push({ t: Date.now(), device, ok, ms, detail });
    if (this.refreshLog.length > MAX_LOG) {
      this.refreshLog = this.refreshLog.slice(-MAX_LOG);
    }
    const line = `[refresh] ${device}: ${ok ? 'OK' : 'ERROR'} (${ms}ms)${detail ? ` - ${detail}` : ''}`;
    if (ok) this.log(line);
    else this.error(line);
  }

  clearLog() {
    this.refreshLog = [];
  }

  // Current schedule per device, diagnostic snapshots and recent refresh log, for the settings page.
  getStatus() {
    const devices = [];
    const diagnostics = [];
    Object.values(this.homey.drivers.getDrivers()).forEach(driver => {
      driver.getDevices().forEach(device => {
        devices.push(device.getScheduleInfo());
        if (typeof device.getDiagnosticInfo === 'function') {
          diagnostics.push(device.getDiagnosticInfo());
        }
      });
    });
    return {
      appVersion: this.manifest.version,
      defaultInterval: this.getDefaultInterval(),
      debugLogging: this.isDebugEnabled(),
      devices,
      diagnostics,
      log: this.refreshLog || [],
    };
  }

};
