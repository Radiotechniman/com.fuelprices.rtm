'use strict';

module.exports = {
  async getData({ homey, query }) {
    return homey.app.getAreaWidgetData({
      deviceId: query.deviceId || '',
      count: 1,
      sort: 'price',
    });
  },

  async refresh({ homey, body }) {
    const deviceId = (body && body.deviceId) || '';
    await homey.app.refreshWidgetDevice({ driver: 'area', deviceId });
    return homey.app.getAreaWidgetData({
      deviceId,
      count: 1,
      sort: 'price',
    });
  },
};
