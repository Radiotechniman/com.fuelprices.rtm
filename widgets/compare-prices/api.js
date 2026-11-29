'use strict';

module.exports = {
  async getData({ homey, query }) {
    return homey.app.getCompareWidgetData({
      deviceIdA: query.deviceIdA || '',
      deviceIdB: query.deviceIdB || '',
      fuel: query.fuel || 'auto',
    });
  },

  async refresh({ homey, body }) {
    const deviceIdA = (body && body.deviceIdA) || '';
    const deviceIdB = (body && body.deviceIdB) || '';
    const fuel = (body && body.fuel) || 'auto';
    const current = homey.app.getCompareWidgetData({ deviceIdA, deviceIdB, fuel });
    const ids = [current.a && current.a.deviceId, current.b && current.b.deviceId].filter(Boolean);
    if (ids.length > 0) await homey.app.refreshWidgetDevice({ deviceIds: ids });
    return homey.app.getCompareWidgetData({ deviceIdA, deviceIdB, fuel });
  },
};
