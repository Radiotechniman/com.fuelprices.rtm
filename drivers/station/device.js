'use strict';

const Homey = require('homey');
const { fetchStations } = require('../../lib/anwb');
const { label, subId, sortRank } = require('../../lib/fuels');
const { isOpenNow } = require('../../lib/hours');
const { formatStamp } = require('../../lib/time');
const { round3 } = require('../../lib/history');

// A station is looked up by its coordinates; the box only needs to be a bit larger than the station itself.
const LOOKUP_RADIUS_KM = 0.15;

module.exports = class StationDevice extends Homey.Device {

  async onInit() {
    this.timer = null;
    this.deleted = false;
    this.lastOpeningHours = null;
    this.lastError = null;
    this.reschedule();
    // Respect auto_refresh=false on app restarts; a newly added device defaults to auto_refresh=true.
    if (this.getSetting('auto_refresh') !== false) {
      // Not awaited: a slow first request must not keep the device (and the pairing screen) waiting.
      this.refresh().catch(this.error);
    }
  }

  reschedule(settings = this.getSettings()) {
    if (this.timer) this.homey.clearInterval(this.timer);
    this.timer = null;
    this.intervalMinutes = null;
    if (settings.auto_refresh === false) return;
    this.intervalMinutes = this.homey.app.effectiveInterval(settings.interval);
    this.timer = this.homey.setInterval(
      () => this.refresh().catch(this.error),
      this.intervalMinutes * 60 * 1000,
    );
  }

  getScheduleInfo() {
    return { name: this.getName(), intervalMinutes: this.intervalMinutes, custom: this.getSetting('interval') > 0 };
  }

  getDiagnosticInfo() {
    const widget = this.getWidgetData();
    return {
      driver: 'station',
      name: this.getName(),
      stationId: this.getData().id,
      address: widget.address,
      autoRefresh: this.getSetting('auto_refresh') !== false,
      intervalMinutes: this.intervalMinutes,
      lastUpdate: widget.lastUpdate,
      lastError: this.lastError,
      open: widget.open,
      fuels: widget.fuels.map(f => ({
        type: f.type,
        price: f.price,
        lowestEver: f.lowestEver,
        highestEver: f.highestEver,
      })),
    };
  }

  async onSettings({ newSettings, changedKeys }) {
    const interval = Number(newSettings.interval);
    if (interval > 0 && interval < 5) throw new Error(this.homey.__('error.interval'));
    if (changedKeys.includes('interval') || changedKeys.includes('auto_refresh')) {
      // Use newSettings directly so we don't race against Homey persisting settings.
      this.reschedule(newSettings);
    }
  }

  async onUninit() {
    if (this.timer) this.homey.clearInterval(this.timer);
    this.timer = null;
  }

  async onDeleted() {
    this.deleted = true;
    if (this.timer) this.homey.clearInterval(this.timer);
    this.timer = null;
  }

  async ensureCapability(id, options) {
    const added = !this.hasCapability(id);
    if (added) await this.addCapability(id);
    if (added && options) await this.setCapabilityOptions(id, options);
  }

  // The flow action passes throwOnError so a failed refresh shows up in the flow instead of only as a warning.
  async refresh({ throwOnError = false } = {}) {
    if (this.deleted) return;
    const { lat, lon } = this.getStore();
    const { id } = this.getData();
    const started = Date.now();
    try {
      const stations = await fetchStations({ lat, lon, radiusKm: LOOKUP_RADIUS_KM });
      if (this.deleted) return;
      const station = stations.find(s => s.id === id);
      if (!station) throw new Error('Station not found in ANWB data');
      this.lastError = null;
      await this.unsetWarning();
      await this.update(station);
      const priceSummary = Object.entries(station.prices)
        .map(([k, v]) => `${k}=€${v.toFixed(3)}`)
        .join(', ');
      this.homey.app.logRefresh({
        device: this.getName(),
        ok: true,
        ms: Date.now() - started,
        detail: `${station.id}: ${priceSummary || 'no prices'}`,
      });
      if (this.homey.app.isDebugEnabled()) {
        this.homey.app.debugLog(
          `${this.getName()} (${station.id})`,
          JSON.stringify({ address: station.address, prices: station.prices }),
        );
      }
    } catch (err) {
      if (this.deleted) return;
      this.lastError = err.message;
      this.homey.app.logRefresh({ device: this.getName(), ok: false, ms: Date.now() - started, detail: err.message });
      await this.setWarning(err.message).catch(this.error);
      if (throwOnError) throw err;
    }
  }

  async update(station) {
    const known = this.getStore().fuels || [];
    const fuels = Object.keys(station.prices).map(type => ({ type, label: label(type, station.fuelNames[type]) }));

    // The station may start selling a fuel it did not offer at pairing time.
    const added = fuels.filter(f => !known.some(k => k.type === f.type));
    if (added.length > 0) await this.setStoreValue('fuels', [...known, ...added]);

    const extremes = this.getStoreValue('extremes') || {};
    for (const f of fuels) {
      const sub = subId(f.type);
      const cap = `measure_fuel_price.${sub}`;
      const lowestCap = `fuel_price_lowest_ever.${sub}`;
      const highestCap = `fuel_price_highest_ever.${sub}`;
      const price = station.prices[f.type];
      const previous = this.hasCapability(cap) ? this.getCapabilityValue(cap) : null;

      const seen = extremes[f.type] || { low: price, high: price };
      extremes[f.type] = { low: Math.min(seen.low, price), high: Math.max(seen.high, price) };

      await this.ensureCapability(cap, { title: { en: f.label, nl: f.label } });
      await this.ensureCapability(lowestCap, {
        title: { en: `${f.label} lowest ever`, nl: `${f.label} laagste ooit` },
      });
      await this.ensureCapability(highestCap, {
        title: { en: `${f.label} highest ever`, nl: `${f.label} hoogste ooit` },
      });
      await this.setCapabilityValue(cap, price);
      await this.setCapabilityValue(lowestCap, extremes[f.type].low);
      await this.setCapabilityValue(highestCap, extremes[f.type].high);

      if (previous != null && price !== previous) {
        await this.homey.flow.getDeviceTriggerCard('station_price_changed')
          .trigger(this, {
            price, previous_price: previous, change: round3(price - previous), fuel: f.label,
          }, { fuelType: f.type })
          .catch(this.error);
      }

      if (previous != null && price < previous) {
        await this.homey.flow.getDeviceTriggerCard('station_price_drops_below')
          .trigger(this, { price, fuel: f.label }, { fuelType: f.type, previous, current: price })
          .catch(this.error);
      }
    }
    await this.setStoreValue('extremes', extremes);
    // Fuels the station stopped selling show no value.
    for (const f of known.filter(k => !(k.type in station.prices))) {
      await this.setCapabilityValue(`measure_fuel_price.${subId(f.type)}`, null).catch(this.error);
    }

    await this.ensureCapability('fuel_station_address');
    await this.setCapabilityValue('fuel_station_address', station.address);
    await this.ensureCapability('fuel_last_update');
    await this.setCapabilityValue('fuel_last_update', formatStamp(new Date(), this.homey.clock.getTimezone()));

    this.lastOpeningHours = station.openingHours || null;
    const open = isOpenNow(station.openingHours, this.homey.clock.getTimezone());
    if (open !== null) {
      await this.ensureCapability('fuel_station_open');
      await this.setCapabilityValue('fuel_station_open', open);
    }

    this.homey.app.notifyWidgets({ driver: 'station', deviceId: this.getId() });
  }

  getWidgetData() {
    const known = this.getStore().fuels || [];
    const fuels = known
      .map(f => {
        const sub = subId(f.type);
        const cap = `measure_fuel_price.${sub}`;
        const price = this.hasCapability(cap) ? this.getCapabilityValue(cap) : null;
        if (typeof price !== 'number') return null;
        const lowCap = `fuel_price_lowest_ever.${sub}`;
        const highCap = `fuel_price_highest_ever.${sub}`;
        return {
          type: f.type,
          label: f.label || label(f.type),
          price,
          lowestEver: this.hasCapability(lowCap) ? this.getCapabilityValue(lowCap) : null,
          highestEver: this.hasCapability(highCap) ? this.getCapabilityValue(highCap) : null,
        };
      })
      .filter(Boolean)
      .sort((a, b) => sortRank(a.type) - sortRank(b.type));

    let open = null;
    if (this.lastOpeningHours) {
      open = isOpenNow(this.lastOpeningHours, this.homey.clock.getTimezone());
    } else if (this.hasCapability('fuel_station_open')) {
      open = this.getCapabilityValue('fuel_station_open');
    }

    return {
      deviceId: this.getId(),
      name: this.getName(),
      address: (this.hasCapability('fuel_station_address') && this.getCapabilityValue('fuel_station_address'))
        || this.getSetting('address') || '',
      open,
      lastUpdate: this.hasCapability('fuel_last_update') ? this.getCapabilityValue('fuel_last_update') : null,
      fuels,
    };
  }

};
