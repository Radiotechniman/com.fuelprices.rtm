'use strict';

module.exports = {
  async getData({ homey, query }) {
    return homey.app.getAreaWidgetData({
      deviceId: query.deviceId || '',
      count: query.count ? Number(query.count) : 5,
      sort: query.sort || 'price',
    });
  },

  async refresh({ homey, body }) {
    const deviceId = (body && body.deviceId) || '';
    await homey.app.refreshWidgetDevice({ driver: 'area', deviceId });
    return homey.app.getAreaWidgetData({
      deviceId,
      count: body && body.count ? Number(body.count) : 5,
      sort: (body && body.sort) || 'price',
    });
  },
};
