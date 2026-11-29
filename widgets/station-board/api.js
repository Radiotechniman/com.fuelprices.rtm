'use strict';

module.exports = {
  async getData({ homey, query }) {
    return homey.app.getStationWidgetData({
      deviceId: query.deviceId || '',
    });
  },

  async refresh({ homey, body }) {
    const deviceId = (body && body.deviceId) || '';
    await homey.app.refreshWidgetDevice({ driver: 'station', deviceId });
    return homey.app.getStationWidgetData({ deviceId });
  },
};
