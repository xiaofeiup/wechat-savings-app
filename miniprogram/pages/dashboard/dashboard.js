const app = getApp();
const { DEFAULT_TAGS, fetchHouseholdTags } = require('../../utils/tag-helper');

const COLOR_PALETTE = ['#07c160', '#36a3f7', '#f56c6c', '#f39c12', '#8d6efc', '#13c2c2', '#909399'];

const ensureSession = async () => {
  if (app.globalData && app.globalData.householdId) {
    return app.globalData.householdId;
  }

  if (!app.bootstrapPromise && typeof app.bootstrap === 'function') {
    app.bootstrapPromise = app.bootstrap();
  }

  if (!app.bootstrapPromise) {
    throw new Error('尚未初始化会话');
  }

  try {
    const result = await app.bootstrapPromise;
    if (result && result.householdId) {
      if (!app.globalData.householdId) {
        app.globalData = {
          ...app.globalData,
          ...result
        };
      }
      return result.householdId;
    }
  } catch (error) {
    console.error('初始化会话失败', error);
    app.bootstrapPromise = null;
    throw error;
  }

  if (app.globalData && app.globalData.householdId) {
    return app.globalData.householdId;
  }

  throw new Error('未能初始化会话');
};

Page({
  data: {
    loading: true,
    plans: [],
    stats: {
      totalSaved: 0,
      planProgress: '0/0',
      currentWeek: { total: 0 },
      currentMonth: { total: 0 },
      weekly: [],
      monthly: [],
      quarterly: [],
      yearly: [],
      fundPool: 0
    },
    recentDeposits: [],
    memberContributions: [],
    contributionColors: [],
    showDepositEditor: false,
    editingDeposit: null,
    depositForm: {
      amount: '',
      note: ''
    },
    savingDeposit: false,
    trendType: 'weekly',
    currentTrendData: [],
    // 显示方式相关
    displayMode: 'detail', // 'chart', 'bar', 'detail'
    showDisplayModeSelector: false,
    // 图表滑动和区间控制
    chartRange: {
      start: 0,
      end: 0,
      total: 0
    },
    chartPageSize: 10, // 默认显示10个数据点，预览间距更紧凑
    showDateRangePicker: false,
    customDateRange: {
      startDate: '',
      endDate: ''
    },
    // 时间范围选项
    timeRangeOptions: [
      { label: '周度', value: 'weekly' },
      { label: '月度', value: 'monthly' },
      { label: '季度', value: 'quarterly' },
      { label: '年度', value: 'yearly' },
      { label: '自定义区间', value: 'custom' }
    ],
    selectedTimeRange: 'weekly',
    showTimeRangeSelector: false,
    showFundInjection: false,
    fundInjectionForm: {
      amount: '',
      type: 'plan',
      planIndex: 0,
      tagIndex: 0
    },
    planNames: [],
    tagLabels: DEFAULT_TAGS.map(item => item.label),
    tagOptions: DEFAULT_TAGS.slice(),
    injecting: false,
    fundPoolDetails: {
      balance: 0,
      sources: {
        wishAdjustments: 0,
        directDeposits: 0
      }
    },
    showFundWithdrawal: false,
    fundWithdrawalForm: {
      amount: '',
      note: ''
    },
    withdrawing: false,
    showFullScreenChart: false,
    fullScreenChartWidth: 750
  },

  onShow() {
    this.loadDashboard();

    // 设置自定义TabBar选中状态
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({
        selected: 2
      });
    }
  },

  async loadDashboard() {
    this.setData({ loading: true });
    try {
      const householdId = await ensureSession();
      if (!householdId) {
        throw new Error('未能获取家庭编号');
      }

      const tagPromise = fetchHouseholdTags();

      const [plansRes, statsRes] = await Promise.all([
        wx.cloud.callFunction({ name: 'planService', data: { action: 'fetchPlans' } }),
        wx.cloud.callFunction({ name: 'statsService', data: { action: 'getStats' } })
      ]);

      // Try to get fund pool details, fallback to basic info if action doesn't exist yet
      let fundPoolDetails = { balance: 0, sources: { wishAdjustments: 0, directDeposits: 0 } };
      try {
        const fundPoolRes = await wx.cloud.callFunction({
          name: 'planService',
          data: { action: 'getFundPoolDetails' }
        });
        fundPoolDetails = fundPoolRes.result.fundPool || fundPoolDetails;
        console.log('获取到资金池详情:', fundPoolDetails);
      } catch (error) {
        console.log('Fund pool details not available yet, using basic info');
        // Use the basic fund pool balance from stats
        fundPoolDetails.balance = statsRes.result.stats.fundPool || 0;
        console.log('使用基础资金池信息:', fundPoolDetails);
      }

      const fetchedTagOptions = await tagPromise;
      const tagOptions = fetchedTagOptions.length ? fetchedTagOptions : DEFAULT_TAGS.slice();

      const plans = (plansRes.result.plans || [])
        .map((plan) => ({
          ...plan,
          ownerNames: Array.isArray(plan.ownerNames) ? plan.ownerNames.join('、') : plan.ownerNames,
          tagLabel: tagOptions.find(tag => tag.value === plan.tag)?.label || '其他'
        }))
        .sort((a, b) => Number(b.weight || 0) - Number(a.weight || 0)); // 按权重倒序排列

      const planNames = plans.map(plan => plan.name);
      const stats = statsRes.result.stats || {};
      const memberContributions = stats.memberContributions || [];
      const contributionColors = memberContributions.map((_, index) => COLOR_PALETTE[index % COLOR_PALETTE.length]);

      this.setData({
        loading: false,
        plans,
        stats: {
          totalSaved: stats.totalSaved || 0,
          planProgress: stats.planProgress || '0/0',
          currentWeek: stats.currentWeek || { total: 0 },
          currentMonth: stats.currentMonth || { total: 0 },
          weekly: stats.weekly || [],
          monthly: stats.monthly || [],
          quarterly: stats.quarterly || [],
          yearly: stats.yearly || [],
          fundPool: stats.fundPool || 0
        },
        recentDeposits: statsRes.result.recentDeposits || [],
        memberContributions,
        contributionColors,
        planNames,
        fundPoolDetails,
        tagLabels: tagOptions.map(tag => tag.label),
        tagOptions
      }, () => {
        this.drawContributionPie(memberContributions);
        this.updateTrendData();
      });
    } catch (error) {
      console.error('加载总览失败', error);
      wx.showToast({ title: '加载失败', icon: 'error' });
      this.setData({ loading: false });
    }
  },

  handleAdjust(event) {
    const { plan } = event.detail;
    if (plan && plan._id) {
      app.globalData.editingPlanId = plan._id;
    }
    wx.switchTab({
      url: '/pages/plans/plans',
      success: () => {
        wx.showToast({
          title: '跳转到编辑页面',
          icon: 'none',
          duration: 1000
        });
      }
    });
  },

  async handleDelete(event) {
    const { plan } = event.detail;
    const { confirm } = await new Promise((resolve) => {
      wx.showModal({
        title: '删除心愿',
        content: `确定删除【${plan.name}】吗？`,
        confirmText: '删除',
        confirmColor: '#ff4d4f',
        success: resolve,
        fail: () => resolve({ confirm: false })
      });
    });

    if (!confirm) {
      return;
    }

    try {
      await wx.cloud.callFunction({
        name: 'planService',
        data: { action: 'deletePlan', planId: plan._id }
      });
      wx.showToast({ title: '已删除' });
      this.loadDashboard();
    } catch (error) {
      console.error('删除失败', error);
      wx.showToast({ title: '删除失败', icon: 'error' });
    }
  },

  handleTouchStart(event) {
    const { pageX } = event.touches[0];
    const { index } = event.currentTarget.dataset;
    this.touchData = {
      startX: pageX,
      index: Number(index)
    };
  },

  handleTouchMove(event) {
    if (!this.touchData) return;

    const { pageX } = event.touches[0];
    const deltaX = pageX - this.touchData.startX;
    const { index } = this.touchData;

    // 只允许向左滑动
    if (deltaX < 0) {
      const offsetX = Math.max(deltaX, -200); // 最大左滑200rpx
      this.setData({
        [`recentDeposits[${index}].offsetX`]: offsetX
      });
    }
  },

  handleTouchEnd(event) {
    if (!this.touchData) return;

    const { pageX } = event.changedTouches[0];
    const deltaX = pageX - this.touchData.startX;
    const { index } = this.touchData;

    // 如果左滑超过100rpx，显示操作按钮
    let finalOffsetX = 0;
    if (deltaX < -100) {
      finalOffsetX = -200;
    }

    this.setData({
      [`recentDeposits[${index}].offsetX`]: finalOffsetX
    });

    this.touchData = null;
  },

  async deleteDeposit(event) {
    const { id } = event.currentTarget.dataset;
    if (!id) return;

    const { confirm } = await new Promise((resolve) => {
      wx.showModal({
        title: '删除存款记录',
        content: '确定删除这条存款记录吗？删除后无法恢复。',
        confirmText: '删除',
        confirmColor: '#ff4d4f',
        success: resolve,
        fail: () => resolve({ confirm: false })
      });
    });

    if (!confirm) return;

    try {
      await wx.cloud.callFunction({
        name: 'planService',
        data: { action: 'deleteDeposit', depositId: id }
      });
      wx.showToast({ title: '已删除' });
      this.loadDashboard();
    } catch (error) {
      console.error('删除失败', error);
      wx.showToast({ title: '删除失败', icon: 'error' });
    }
  },

  openDepositEditor(event) {
    const { id } = event.currentTarget.dataset;
    if (!id) {
      return;
    }
    const target = (this.data.recentDeposits || []).find((item) => item._id === id);
    if (!target) {
      return;
    }
    this.setData({
      showDepositEditor: true,
      editingDeposit: target,
      depositForm: {
        amount: typeof target.amount === 'number' ? Number(target.amount || 0).toFixed(2) : `${target.amount}`,
        note: target.note || ''
      }
    });
  },

  closeDepositEditor() {
    if (this.data.savingDeposit) {
      return;
    }
    this.setData({
      showDepositEditor: false,
      editingDeposit: null,
      depositForm: {
        amount: '',
        note: ''
      }
    });
  },

  handleDepositFormInput(event) {
    const { field } = event.currentTarget.dataset;
    if (!field) {
      return;
    }
    this.setData({
      depositForm: {
        ...this.data.depositForm,
        [field]: event.detail.value
      }
    });
  },

  async submitDepositEdit() {
    if (this.data.savingDeposit) {
      return;
    }

    const { editingDeposit, depositForm } = this.data;
    if (!editingDeposit) {
      return;
    }

    const amount = Number(depositForm.amount);
    if (!amount || amount <= 0) {
      wx.showToast({ title: '请输入有效金额', icon: 'none' });
      return;
    }

    const note = (depositForm.note || '').trim();

    this.setData({ savingDeposit: true });
    try {
      await wx.cloud.callFunction({
        name: 'planService',
        data: {
          action: 'updateDeposit',
          depositId: editingDeposit._id,
          amount,
          note
        }
      });

      wx.showToast({ title: '已更新' });
      this.setData({
        showDepositEditor: false,
        editingDeposit: null,
        depositForm: {
          amount: '',
          note: ''
        }
      });
      await this.loadDashboard();
    } catch (error) {
      console.error('更新存款失败', error);
      wx.showToast({ title: '更新失败', icon: 'error' });
    } finally {
      this.setData({ savingDeposit: false });
    }
  },

  switchTrendType(event) {
    const trendType = event.currentTarget.dataset.type;
    this.setData({
      trendType,
      selectedTimeRange: trendType
    }, () => {
      this.updateTrendData();
    });
  },

  // 切换时间范围选择器
  toggleTimeRangeSelector() {
    this.setData({
      showTimeRangeSelector: !this.data.showTimeRangeSelector
    });
  },

  // 选择时间范围
  selectTimeRange(event) {
    const range = event.currentTarget.dataset.range;

    if (range === 'custom') {
      // 如果选择自定义区间，显示日期选择器
      this.setData({
        showTimeRangeSelector: false,
        showDateRangePicker: true,
        selectedTimeRange: range
      });
    } else {
      // 选择预设区间
      this.setData({
        trendType: range,
        selectedTimeRange: range,
        showTimeRangeSelector: false
      }, () => {
        this.updateTrendData();
      });
    }
  },

  updateTrendData() {
    const { stats, trendType, chartPageSize } = this.data;
    let allTrendData = [];

    switch (trendType) {
      case 'weekly':
        allTrendData = stats.weekly || [];
        break;
      case 'monthly':
        allTrendData = stats.monthly || [];
        break;
      case 'quarterly':
        allTrendData = stats.quarterly || [];
        break;
      case 'yearly':
        allTrendData = stats.yearly || [];
        break;
      default:
        allTrendData = stats.weekly || [];
    }

    const total = allTrendData.length;

    if (!total) {
      this.setData({
        currentTrendData: [],
        chartRange: { start: 0, end: 0, total: 0 },
        allTrendData: []
      });
      return;
    }

    const desiredCount = Math.min(total, chartPageSize || 7);

    // 找当前周期；没有就用最后一条
    let currentIndex = allTrendData.findIndex(item => item && item.isCurrent);
    if (currentIndex === -1) {
      currentIndex = total - 1;
    }

    // 先尝试以当前周期为右边界
    let start = Math.max(0, currentIndex - desiredCount + 1);
    let end = Math.min(total, start + desiredCount);

    // 若当前周期不在选区最右侧，向右补齐
    if (end - 1 < currentIndex) {
      const shift = currentIndex - (end - 1);
      end = Math.min(total, end + shift);
      start = Math.max(0, end - desiredCount);
    }

    const currentTrendData = allTrendData.slice(start, end);

    this.setData({
      currentTrendData: currentTrendData,
      chartRange: {
        start: start,
        end: end,
        total: total
      },
      allTrendData: allTrendData
    }, () => {
      // 数据更新后重新绘制图表
      const { displayMode } = this.data;
      if (displayMode === 'chart') {
        setTimeout(() => this.drawLineChart(), 100);
      } else if (displayMode === 'bar') {
        setTimeout(() => this.drawBarChart(), 100);
      }
    });
  },

  showFundInjection() {
    this.setData({
      showFundInjection: true,
      fundInjectionForm: {
        amount: '',
        type: 'plan',
        planIndex: 0,
        tagIndex: 0
      }
    });
  },

  closeFundInjection() {
    if (this.data.injecting) return;
    this.setData({
      showFundInjection: false,
      injecting: false,
      fundInjectionForm: {
        amount: '',
        type: 'plan',
        planIndex: 0,
        tagIndex: 0
      }
    });
  },

  showFundWithdrawal() {
    this.setData({
      showFundWithdrawal: true,
      fundWithdrawalForm: {
        amount: '',
        note: ''
      }
    });
  },

  closeFundWithdrawal() {
    if (this.data.withdrawing) return;
    this.setData({
      showFundWithdrawal: false,
      fundWithdrawalForm: {
        amount: '',
        note: ''
      }
    });
  },

  handleFundWithdrawalInput(event) {
    const { field } = event.currentTarget.dataset;
    if (!field) return;

    this.setData({
      [`fundWithdrawalForm.${field}`]: event.detail.value
    });
  },

  handleFundInjectionInput(event) {
    const { field } = event.currentTarget.dataset;
    this.setData({
      [`fundInjectionForm.${field}`]: event.detail.value
    });
  },

  handleInjectionTypeChange(event) {
    this.setData({
      'fundInjectionForm.type': event.detail.value
    });
  },

  handlePlanChange(event) {
    this.setData({
      'fundInjectionForm.planIndex': Number(event.detail.value)
    });
  },

  handleTagChangeForInjection(event) {
    this.setData({
      'fundInjectionForm.tagIndex': Number(event.detail.value)
    });
  },

  async submitFundInjection() {
    if (this.data.injecting) return;

    const { fundInjectionForm, stats, plans } = this.data;
    const amount = Number(fundInjectionForm.amount);

    if (!amount || amount <= 0) {
      wx.showToast({ title: '请输入有效金额', icon: 'none' });
      return;
    }

    if (amount > this.data.fundPoolDetails.balance) {
      wx.showToast({ title: '注入金额不能超过资金池余额', icon: 'none' });
      return;
    }

    this.setData({ injecting: true });

    try {
      const actionData = {
        action: 'injectFromFundPool',
        amount,
        type: fundInjectionForm.type
      };

      if (fundInjectionForm.type === 'plan') {
        const safePlanIndex = Math.max(0, Math.min(plans.length - 1, fundInjectionForm.planIndex));
        const selectedPlan = plans[safePlanIndex];
        if (selectedPlan) {
          actionData.planId = selectedPlan._id;
        }
      } else if (fundInjectionForm.type === 'tag') {
        const options = this.data.tagOptions || [];
        const safeTagIndex = Math.max(0, Math.min(options.length - 1, fundInjectionForm.tagIndex));
        const tagOption = options[safeTagIndex];
        actionData.tag = tagOption ? tagOption.value : 'other';
      }

      await wx.cloud.callFunction({
        name: 'planService',
        data: actionData
      });

      wx.showToast({ title: '注入成功' });
      this.setData({
        showFundInjection: false,
        fundInjectionForm: {
          amount: '',
          type: 'plan',
          planIndex: 0,
          tagIndex: 0
        }
      });

      // 立即更新资金池信息
      try {
        const fundPoolRes = await wx.cloud.callFunction({
          name: 'planService',
          data: { action: 'getFundPoolDetails' }
        });
        this.setData({
          fundPoolDetails: fundPoolRes.result.fundPool || this.data.fundPoolDetails
        });
      } catch (error) {
        console.log('更新资金池详情失败:', error);
      }

      this.loadDashboard();
    } catch (error) {
      console.error('资金池注入失败', error);
      wx.showToast({ title: '注入失败', icon: 'error' });
    } finally {
      this.setData({ injecting: false });
    }
  },

  async submitFundWithdrawal() {
    if (this.data.withdrawing) return;

    const { fundWithdrawalForm, fundPoolDetails } = this.data;
    const amount = Number(fundWithdrawalForm.amount);

    if (!amount || amount <= 0) {
      wx.showToast({ title: '请输入有效金额', icon: 'none' });
      return;
    }

    if (amount > Number(fundPoolDetails.balance || 0)) {
      wx.showToast({ title: '金额超过资金池余额', icon: 'none' });
      return;
    }

    this.setData({ withdrawing: true });

    try {
      await wx.cloud.callFunction({
        name: 'planService',
        data: {
          action: 'withdrawFromFundPool',
          amount,
          note: (fundWithdrawalForm.note || '').trim()
        }
      });

      wx.showToast({ title: '已转出' });
      this.setData({
        showFundWithdrawal: false,
        fundWithdrawalForm: {
          amount: '',
          note: ''
        }
      });

      await this.loadDashboard();
    } catch (error) {
      console.error('资金池转出失败', error);
      wx.showToast({ title: error.message || '转出失败', icon: 'error' });
    } finally {
      this.setData({ withdrawing: false });
    }
  },



  noop() {},


  drawContributionPie(contributions = []) {
    const ctx = wx.createCanvasContext('contributionPie', this);
    const size = 200;
    const radius = size / 2 - 10;
    const centerX = size / 2;
    const centerY = size / 2;

    ctx.clearRect(0, 0, size, size);

    const total = contributions.reduce((sum, item) => sum + Number(item.total || 0), 0);

    if (!total) {
      ctx.beginPath();
      ctx.setFillStyle('#f5f7fa');
      ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.setFillStyle('#909399');
      ctx.setFontSize(16);
      ctx.setTextAlign('center');
      ctx.setTextBaseline('middle');
      ctx.fillText('暂无数据', centerX, centerY);
      ctx.draw();
      return;
    }

    let startAngle = -Math.PI / 2;
    contributions.forEach((item, index) => {
      const value = Number(item.total || 0);
      if (value <= 0) {
        return;
      }
      const percent = value / total;
      const angle = percent * Math.PI * 2;
      const endAngle = startAngle + angle;

      ctx.beginPath();
      ctx.moveTo(centerX, centerY);
      ctx.arc(centerX, centerY, radius, startAngle, endAngle);
      ctx.closePath();
      ctx.setFillStyle(this.data.contributionColors[index] || COLOR_PALETTE[index % COLOR_PALETTE.length]);
      ctx.fill();

      startAngle = endAngle;
    });

    ctx.draw();
  },

  // 显示模式选择相关方法
  toggleDisplayModeSelector() {
    this.setData({
      showDisplayModeSelector: !this.data.showDisplayModeSelector
    });
  },

  selectDisplayMode(event) {
    const mode = event.currentTarget.dataset.mode;
    this.setData({
      displayMode: mode,
      showDisplayModeSelector: false
    }, () => {
      // 切换到图表模式时自动绘制
      if (mode === 'chart') {
        setTimeout(() => this.drawLineChart(), 100);
      } else if (mode === 'bar') {
        setTimeout(() => this.drawBarChart(), 100);
      }
    });
  },

  // 格式化数值显示
  formatValue(value) {
    if (value >= 10000) {
      return (value / 10000).toFixed(1) + '万';
    } else if (value >= 1000) {
      return (value / 1000).toFixed(1) + 'k';
    }
    return value.toFixed(0);
  },

  // 绘制曲线图
  drawLineChart() {
    const ctx = wx.createCanvasContext('trendChart');
    const canvasWidth = 380;
    const canvasHeight = 280; // 从450降低到280
    const padding = 25; // 减少padding
    const bottomSpace = 25; // 为横坐标标签留出空间
    const chartWidth = canvasWidth - padding * 2;
    const chartHeight = canvasHeight - padding - bottomSpace - 15;

    ctx.clearRect(0, 0, canvasWidth, canvasHeight);

    const data = this.data.currentTrendData;
    if (!data.length) return;

    // 预览图紧凑布局：从坐标轴原点开始，充分利用图表宽度
    const maxSpacing = 50; // 最大间距
    const minSpacing = 25; // 最小间距，保证紧凑

    let actualSpacing = data.length <= 1 ? 0 : chartWidth / Math.max(1, data.length - 1);
    actualSpacing = Math.max(minSpacing, Math.min(maxSpacing, actualSpacing));

    // 第一个点从坐标轴原点开始
    const baseX = padding;

    // 获取最大值和最小值用于缩放
    const values = data.map(item => Number(item.total) || 0);
    const maxValue = Math.max(...values);
    const minValue = Math.min(...values);
    const valueRange = maxValue - minValue || 1;

    if (maxValue === 0) return;

    // 绘制坐标轴
    ctx.setStrokeStyle('#e4e7ed');
    ctx.setLineWidth(1);
    ctx.beginPath();
    // Y轴
    ctx.moveTo(padding, padding);
    ctx.lineTo(padding, canvasHeight - bottomSpace - 20);
    // X轴
    ctx.lineTo(canvasWidth - padding, canvasHeight - bottomSpace - 20);
    ctx.stroke();

    // 绘制纵坐标刻度和标签
    const yTicks = 5;
    for (let i = 0; i <= yTicks; i++) {
      const value = minValue + (valueRange * i) / yTicks;
      const y = canvasHeight - bottomSpace - 20 - ((value - minValue) * chartHeight) / valueRange;

      // 绘制刻度线
      ctx.setStrokeStyle('#f0f0f0');
      ctx.setLineWidth(0.5);
      ctx.beginPath();
      ctx.moveTo(padding, y);
      ctx.lineTo(canvasWidth - padding, y);
      ctx.stroke();

      // 绘制纵坐标标签
      ctx.setFillStyle('#666666');
      ctx.setFontSize(10);
      ctx.setTextAlign('right');
      ctx.setTextBaseline('middle');
      ctx.fillText(this.formatValue(value), padding - 5, y);
    }

    // 先绘制连线 - 当前周期紧贴右边
    ctx.setStrokeStyle('#07c160');
    ctx.setLineWidth(2);
    ctx.beginPath();

    data.forEach((item, index) => {
      const value = Number(item.total) || 0;
      const x = data.length === 1
        ? canvasWidth - padding
        : baseX + actualSpacing * index;
      const y = canvasHeight - bottomSpace - 20 - ((value - minValue) * chartHeight) / valueRange;

      if (index === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.stroke();

    // 再绘制数据点和标签
    data.forEach((item, index) => {
      const value = Number(item.total) || 0;
      const x = data.length === 1
        ? canvasWidth - padding
        : baseX + actualSpacing * index;
      const y = canvasHeight - bottomSpace - 20 - ((value - minValue) * chartHeight) / valueRange;

      // 绘制数据点
      ctx.setFillStyle('#07c160');
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();

      // 显示数据值 - 只在间距足够时显示
      if (actualSpacing > 35) {
        ctx.setFillStyle('#07c160');
        ctx.setFontSize(8);
        ctx.setTextAlign('center');
        ctx.setTextBaseline('bottom');
        ctx.fillText(this.formatValue(value), x, y - 6);
      }

      // 绘制横坐标标签 - 显示在坐标轴下方，保留完整信息
      ctx.setFillStyle('#666666');
      ctx.setFontSize(8);
      ctx.setTextAlign('center');
      ctx.setTextBaseline('top');
      let labelText = item.label || `${index + 1}`;
      // 只去掉汉字，保留完整的时间信息
      if (labelText.includes('第') && labelText.includes('周')) {
        labelText = labelText.replace('第', '').replace('周', '');
      } else if (labelText.includes('-')) {
        // 对于月度数据，只显示月份
        const parts = labelText.split('-');
        labelText = parts.length > 1 ? parts[1] : labelText;
      }
      // 不进行进一步的简化，保留季度等完整信息
      ctx.fillText(labelText, x, canvasHeight - bottomSpace - 15);
    });

    ctx.draw();
  },

  // 绘制柱状图
  drawBarChart() {
    const ctx = wx.createCanvasContext('trendChart');
    const canvasWidth = 380;
    const canvasHeight = 280; // 从450降低到280
    const padding = 25; // 减少padding
    const bottomSpace = 25; // 为横坐标标签留出空间
    const chartWidth = canvasWidth - padding * 2;
    const chartHeight = canvasHeight - padding - bottomSpace - 15;

    ctx.clearRect(0, 0, canvasWidth, canvasHeight);

    const data = this.data.currentTrendData;
    if (!data.length) return;

    // 预览图紧凑布局：从坐标轴原点开始，充分利用图表宽度
    const maxSpacing = 50; // 最大间距
    const minSpacing = 25; // 最小间距，保证紧凑

    let centerSpacing = data.length <= 1 ? 0 : chartWidth / Math.max(1, data.length - 1);
    centerSpacing = Math.max(minSpacing, Math.min(maxSpacing, centerSpacing));

    // 第一个柱子从坐标轴原点开始
    const baseX = padding;

    // 获取最大值和最小值用于缩放
    const values = data.map(item => Number(item.total) || 0);
    const maxValue = Math.max(...values);
    const minValue = Math.min(...values);
    const valueRange = maxValue - minValue || 1;

    if (maxValue === 0) return;

    // 绘制坐标轴
    ctx.setStrokeStyle('#e4e7ed');
    ctx.setLineWidth(1);
    ctx.beginPath();
    // Y轴
    ctx.moveTo(padding, padding);
    ctx.lineTo(padding, canvasHeight - bottomSpace - 20);
    // X轴
    ctx.lineTo(canvasWidth - padding, canvasHeight - bottomSpace - 20);
    ctx.stroke();

    // 绘制纵坐标刻度和标签
    const yTicks = 5;
    for (let i = 0; i <= yTicks; i++) {
      const value = minValue + (valueRange * i) / yTicks;
      const y = canvasHeight - bottomSpace - 20 - ((value - minValue) * chartHeight) / valueRange;

      // 绘制刻度线
      ctx.setStrokeStyle('#f0f0f0');
      ctx.setLineWidth(0.5);
      ctx.beginPath();
      ctx.moveTo(padding, y);
      ctx.lineTo(canvasWidth - padding, y);
      ctx.stroke();

      // 绘制纵坐标标签
      ctx.setFillStyle('#666666');
      ctx.setFontSize(10);
      ctx.setTextAlign('right');
      ctx.setTextBaseline('middle');
      ctx.fillText(this.formatValue(value), padding - 5, y);
    }

    const totalBars = data.length;

    data.forEach((item, index) => {
      const value = Number(item.total) || 0;
      const barHeight = ((value - minValue) * chartHeight) / valueRange;

      const centerX = totalBars === 1
        ? canvasWidth - padding - 10 // 留一点内边距
        : baseX + centerSpacing * index;
      const barWidth = Math.max(8, centerSpacing ? Math.min(30, centerSpacing * 0.7) : 20);
      const x = totalBars === 1 ? canvasWidth - padding - barWidth : centerX - barWidth / 2;

      const y = canvasHeight - bottomSpace - 20 - barHeight;

      // 绘制柱子
      ctx.setFillStyle('#07c160');
      ctx.fillRect(x, y, barWidth, barHeight);

      // 显示数据值 - 只在柱子足够宽时显示
      if (barWidth > 12) {
        ctx.setFillStyle('#07c160');
        ctx.setFontSize(8);
        ctx.setTextAlign('center');
        ctx.setTextBaseline('bottom');
        ctx.fillText(this.formatValue(value), x + barWidth / 2, y - 3);
      }

      // 绘制横坐标标签 - 显示在坐标轴下方，保留完整信息
      ctx.setFillStyle('#666666');
      ctx.setFontSize(8);
      ctx.setTextAlign('center');
      ctx.setTextBaseline('top');
      let labelText = item.label || `${index + 1}`;
      // 只去掉汉字，保留完整的时间信息
      if (labelText.includes('第') && labelText.includes('周')) {
        labelText = labelText.replace('第', '').replace('周', '');
      } else if (labelText.includes('-')) {
        // 对于月度数据，只显示月份
        const parts = labelText.split('-');
        labelText = parts.length > 1 ? parts[1] : labelText;
      }
      // 不进行进一步的简化，保留季度等完整信息
      const labelX = totalBars === 1 ? x + barWidth / 2 : Math.min(centerX, canvasWidth - padding);
      ctx.fillText(labelText, labelX, canvasHeight - bottomSpace - 15);
    });

    ctx.draw();
  },

  // 图表滑动控制
  onChartPrev() {
    const { chartRange, chartPageSize, allTrendData } = this.data;
    if (chartRange.start > 0) {
      const newStart = Math.max(0, chartRange.start - chartPageSize);
      const newEnd = Math.min(allTrendData.length, newStart + chartPageSize);

      this.setData({
        chartRange: {
          start: newStart,
          end: newEnd,
          total: chartRange.total
        },
        currentTrendData: allTrendData.slice(newStart, newEnd)
      }, () => {
        this.redrawChart();
      });
    }
  },

  onChartNext() {
    const { chartRange, chartPageSize, allTrendData } = this.data;
    if (chartRange.end < chartRange.total) {
      const newStart = Math.min(allTrendData.length - chartPageSize, chartRange.end);
      const newEnd = Math.min(allTrendData.length, newStart + chartPageSize);

      this.setData({
        chartRange: {
          start: newStart,
          end: newEnd,
          total: chartRange.total
        },
        currentTrendData: allTrendData.slice(newStart, newEnd)
      }, () => {
        this.redrawChart();
      });
    }
  },

  // 调整显示数量
  onPageSizeChange(event) {
    const sizeOptions = [5, 7, 10, 15, 20];
    const selectedIndex = Number(event.detail.value);
    const newPageSize = sizeOptions[selectedIndex];
    const { chartRange, allTrendData } = this.data;
    const newEnd = Math.min(allTrendData.length, chartRange.start + newPageSize);

    this.setData({
      chartPageSize: newPageSize,
      chartRange: {
        start: chartRange.start,
        end: newEnd,
        total: chartRange.total
      },
      currentTrendData: allTrendData.slice(chartRange.start, newEnd)
    }, () => {
      this.redrawChart();
    });
  },

  // 重新绘制图表
  redrawChart() {
    const { displayMode } = this.data;
    if (displayMode === 'chart') {
      setTimeout(() => this.drawLineChart(), 100);
    } else if (displayMode === 'bar') {
      setTimeout(() => this.drawBarChart(), 100);
    }
  },

  // 显示日期范围选择器
  showDateRangePicker() {
    this.setData({
      showDateRangePicker: true
    });
  },

  // 关闭日期范围选择器
  closeDateRangePicker() {
    this.setData({
      showDateRangePicker: false
    });
  },

  // 处理自定义日期输入
  onDateInput(event) {
    const { field } = event.currentTarget.dataset;
    console.log('日期选择:', field, event.detail.value);
    this.setData({
      [`customDateRange.${field}`]: event.detail.value
    });
  },

  // 应用自定义日期范围
  async applyDateRange() {
    const { customDateRange, trendType } = this.data;

    console.log('应用日期范围:', customDateRange);

    if (!customDateRange.startDate || !customDateRange.endDate) {
      wx.showToast({ title: '请选择完整的日期范围', icon: 'none' });
      return;
    }

    if (new Date(customDateRange.startDate) >= new Date(customDateRange.endDate)) {
      wx.showToast({ title: '开始日期必须早于结束日期', icon: 'none' });
      return;
    }

    try {
      wx.showLoading({ title: '加载数据中' });

      console.log('调用云函数参数:', {
        action: 'getCustomRangeStats',
        startDate: customDateRange.startDate,
        endDate: customDateRange.endDate,
        trendType: trendType
      });

      // 调用云函数获取自定义范围的数据
      const { result } = await wx.cloud.callFunction({
        name: 'statsService',
        data: {
          action: 'getCustomRangeStats',
          startDate: customDateRange.startDate,
          endDate: customDateRange.endDate,
          trendType: trendType
        }
      });

      wx.hideLoading();
      console.log('云函数返回结果:', result);

      if (result && result.trendData) {
        // 更新状态以显示自定义范围
        this.setData({
          allTrendData: result.trendData,
          currentTrendData: result.trendData.slice(0, this.data.chartPageSize),
          chartRange: {
            start: 0,
            end: Math.min(result.trendData.length, this.data.chartPageSize),
            total: result.trendData.length
          },
          showDateRangePicker: false,
          selectedTimeRange: 'custom'
        }, () => {
          this.redrawChart();
          wx.showToast({
            title: `加载了${result.totalRecords}条记录`,
            icon: 'success'
          });
        });
      } else {
        wx.showToast({ title: '该时间段内暂无数据', icon: 'none' });
        this.setData({ showDateRangePicker: false });
      }
    } catch (error) {
      wx.hideLoading();
      console.error('获取自定义范围数据失败', error);
      wx.showToast({
        title: error.message || '获取数据失败',
        icon: 'error'
      });
    }
  },

  // 显示全屏图表
  showFullScreenChart() {
    const { allTrendData, displayMode } = this.data;

    // 计算全屏图表宽度，优化数据点间距
    const dataCount = allTrendData ? allTrendData.length : 7;
    const minWidth = 750; // 最小宽度
    const pointWidth = dataCount <= 7 ? 80 : dataCount <= 12 ? 60 : 50; // 根据数据量调整间距
    const calculatedWidth = Math.max(minWidth, dataCount * pointWidth + 160); // 加160为左右边距

    this.setData({
      showFullScreenChart: true,
      fullScreenChartWidth: calculatedWidth,
      currentTrendData: allTrendData || this.data.currentTrendData
    }, () => {
      // 绘制全屏图表
      setTimeout(() => {
        this.drawFullScreenChart(displayMode);
      }, 100);
    });
  },

  // 隐藏全屏图表
  hideFullScreenChart() {
    this.setData({
      showFullScreenChart: false
    });
  },

  // 绘制全屏图表
  drawFullScreenChart(mode = 'chart') {
    const ctx = wx.createCanvasContext('fullscreenTrendChart');
    const data = this.data.currentTrendData;

    // 根据数据量动态调整画布宽度和间距
    const dataCount = data.length;
    const minSpacing = 50; // 最小点间距
    const maxSpacing = 80; // 最大点间距
    const optimalSpacing = Math.max(minSpacing, Math.min(maxSpacing, 60)); // 优化后的间距

    const padding = 50;
    const canvasWidth = Math.max(500, dataCount * optimalSpacing + padding * 2);
    const canvasHeight = 400;
    const chartWidth = canvasWidth - padding * 2;
    const chartHeight = canvasHeight - padding * 2 - 40;

    // 更新fullScreenChartWidth以匹配计算出的宽度
    this.setData({ fullScreenChartWidth: canvasWidth });

    ctx.clearRect(0, 0, canvasWidth, canvasHeight);

    if (!data.length) return;

    // 获取最大值和最小值用于缩放
    const values = data.map(item => Number(item.total) || 0);
    const maxValue = Math.max(...values);
    const minValue = Math.min(...values);
    const valueRange = maxValue - minValue || 1;

    if (maxValue === 0) return;

    // 绘制坐标轴
    ctx.setStrokeStyle('#e4e7ed');
    ctx.setLineWidth(2);
    ctx.beginPath();
    // Y轴
    ctx.moveTo(padding, padding);
    ctx.lineTo(padding, canvasHeight - padding - 50);
    // X轴
    ctx.lineTo(canvasWidth - padding, canvasHeight - padding - 50);
    ctx.stroke();

    // 绘制纵坐标刻度和标签
    const yTicks = 6;
    for (let i = 0; i <= yTicks; i++) {
      const value = minValue + (valueRange * i) / yTicks;
      const y = canvasHeight - padding - 50 - ((value - minValue) * chartHeight) / valueRange;

      // 绘制刻度线
      ctx.setStrokeStyle('#f0f0f0');
      ctx.setLineWidth(1);
      ctx.beginPath();
      ctx.moveTo(padding, y);
      ctx.lineTo(canvasWidth - padding, y);
      ctx.stroke();

      // 绘制纵坐标标签
      ctx.setFillStyle('#666666');
      ctx.setFontSize(14);
      ctx.setTextAlign('right');
      ctx.setTextBaseline('middle');
      ctx.fillText(this.formatValue(value), padding - 8, y);
    }

    if (mode === 'bar') {
      // 绘制柱状图 - 使用紧凑布局
      const totalBars = data.length;
      const availableWidth = chartWidth - 20;
      const barWidth = Math.max(12, availableWidth / totalBars * 0.75);
      const barSpacing = (availableWidth - barWidth * totalBars) / (totalBars + 1);

      data.forEach((item, index) => {
        const value = Number(item.total) || 0;
        const barHeight = ((value - minValue) * chartHeight) / valueRange;
        const x = padding + 10 + barSpacing + index * (barWidth + barSpacing);
        const y = canvasHeight - padding - 40 - barHeight;

        // 绘制柱子
        ctx.setFillStyle('#07c160');
        ctx.fillRect(x, y, barWidth, barHeight);

        // 显示数据值
        ctx.setFillStyle('#07c160');
        ctx.setFontSize(12);
        ctx.setTextAlign('center');
        ctx.setTextBaseline('bottom');
        ctx.fillText(this.formatValue(value), x + barWidth / 2, y - 8);

        // 绘制横坐标标签
        ctx.setFillStyle('#666666');
        ctx.setFontSize(11);
        ctx.setTextAlign('center');
        ctx.setTextBaseline('top');
        let labelText = item.label || `${index + 1}`;
        // 简化标签显示，去掉"第"和"周"字
        if (labelText.includes('第') && labelText.includes('周')) {
          labelText = labelText.replace('第', '').replace('周', '');
        } else if (labelText.includes('-')) {
          // 对于月度数据，只显示月份
          const parts = labelText.split('-');
          labelText = parts.length > 1 ? parts[1] : labelText;
        }
        ctx.fillText(labelText, x + barWidth / 2, canvasHeight - padding - 25);
      });
    } else {
      // 绘制曲线图 - 先绘制连线，使用优化的间距
      ctx.setStrokeStyle('#07c160');
      ctx.setLineWidth(3);
      ctx.beginPath();

      data.forEach((item, index) => {
        const value = Number(item.total) || 0;
        const x = data.length > 1
          ? padding + (index * chartWidth) / (data.length - 1)
          : padding + chartWidth / 2;
        const y = canvasHeight - padding - 50 - ((value - minValue) * chartHeight) / valueRange;

        if (index === 0) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
      });
      ctx.stroke();

      // 再绘制数据点和标签
      data.forEach((item, index) => {
        const value = Number(item.total) || 0;
        const x = data.length > 1
          ? padding + (index * chartWidth) / (data.length - 1)
          : padding + chartWidth / 2;
        const y = canvasHeight - padding - 50 - ((value - minValue) * chartHeight) / valueRange;

        // 绘制数据点
        ctx.setFillStyle('#07c160');
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fill();

        // 显示数据值
        ctx.setFillStyle('#07c160');
        ctx.setFontSize(12);
        ctx.setTextAlign('center');
        ctx.setTextBaseline('bottom');
        ctx.fillText(this.formatValue(value), x, y - 12);

        // 绘制横坐标标签
        ctx.setFillStyle('#666666');
        ctx.setFontSize(11);
        ctx.setTextAlign('center');
        ctx.setTextBaseline('top');
        let labelText = item.label || `${index + 1}`;
        // 简化标签显示，去掉"第"和"周"字
        if (labelText.includes('第') && labelText.includes('周')) {
          labelText = labelText.replace('第', '').replace('周', '');
        } else if (labelText.includes('-')) {
          // 对于月度数据，只显示月份
          const parts = labelText.split('-');
          labelText = parts.length > 1 ? parts[1] : labelText;
        }
        ctx.fillText(labelText, x, canvasHeight - padding - 25);
      });
    }

    ctx.draw();
  },

  noop() {
    // 防止事件冒泡
  }
});
