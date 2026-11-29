'use strict';

module.exports = {
  async getData({ homey, query }) {
    return homey.app.getOverviewWidgetData({
      filter: query.filter || 'all',
    });
  },

  async refresh({ homey, body }) {
    const filter = (body && body.filter) || 'all';
    await homey.app.refreshWidgetDevice({ filter });
    return homey.app.getOverviewWidgetData({ filter });
  },
};
