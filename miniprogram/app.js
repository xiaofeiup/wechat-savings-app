const appState = {
  user: null,
  householdId: '',
  plans: [],
  members: [],
  editingPlanId: '',
  stats: {
    totalSaved: 0,
    weekly: [],
    monthly: []
  }
};

App({
  globalData: appState,

  onLaunch() {
    if (wx.cloud) {
      wx.cloud.init({
        traceUser: true
      });
    } else {
      console.error('请使用基础库 2.2.3 或以上以使用云能力');
    }

    this.bootstrapPromise = this.bootstrap();
  },

  async bootstrap() {
    wx.showLoading({ title: '初始化中', mask: true });
    try {
      const { result } = await wx.cloud.callFunction({
        name: 'planService',
        data: { action: 'initSession' }
      });

      this.globalData = {
        ...this.globalData,
        ...result
      };
      return result;
    } catch (error) {
      console.error('初始化失败', error);
      wx.showToast({ title: '初始化失败', icon: 'error' });
      throw error;
    } finally {
      wx.hideLoading();
    }
  }
});
