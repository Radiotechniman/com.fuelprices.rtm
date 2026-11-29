'use strict';

module.exports = {
  async getData({ homey, query }) {
    return homey.app.getSinglePriceWidgetData({
      deviceId: query.deviceId || '',
      fuel: query.fuel || 'auto',
    });
  },

  async refresh({ homey, body }) {
    const deviceId = (body && body.deviceId) || '';
    const fuel = (body && body.fuel) || 'auto';
    await homey.app.refreshWidgetDevice({ driver: 'any', deviceId });
    return homey.app.getSinglePriceWidgetData({ deviceId, fuel });
  },
};
