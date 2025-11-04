const app = getApp();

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

const tagOptions = [
  { label: '住房', value: 'housing' },
  { label: '电子设备', value: 'electronics' },
  { label: '出行', value: 'travel' },
  { label: '餐饮', value: 'food' },
  { label: '其他', value: 'other' }
];

const typeOptions = [
  { label: '分配到心愿', value: 'plan' },
  { label: '按标签分配', value: 'tag' },
  { label: '存入资金池', value: 'pool' }
];

const defaultForm = () => ({
  amount: '',
  memberIndex: 0,
  note: '',
  tagIndex: 0,
  depositType: 'plan'
});

Page({
  data: {
    loading: true,
    plans: [],
    members: [],
    memberLabels: ['请选择成员'],
    tagLabels: tagOptions.map(item => item.label),
    typeOptions,
    form: defaultForm(),
    allocationResult: {
      totalAmount: 0,
      unallocated: 0,
      allocations: []
    },
    recentDeposits: [],
    planChanges: [],
    showDepositEditor: false,
    editingDeposit: null,
    depositForm: {
      amount: '',
      note: ''
    },
    savingDeposit: false
  },

  onShow() {
    this.loadContext();

    // 设置自定义TabBar选中状态
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({
        selected: 1
      });
    }
  },

  async loadContext() {
    this.setData({ loading: true });
    try {
      const householdId = await ensureSession();
      if (!householdId) {
        throw new Error('未能获取家庭编号');
      }

      const [plansRes, statsRes, planChangesRes] = await Promise.all([
        wx.cloud.callFunction({
          name: 'planService',
          data: { action: 'fetchPlans' }
        }),
        wx.cloud.callFunction({
          name: 'statsService',
          data: { action: 'getStats' }
        }),
        wx.cloud.callFunction({
          name: 'planService',
          data: { action: 'fetchPlanChanges' }
        })
      ]);

      const plans = (plansRes.result.plans || [])
        .map((plan) => {
          // 根据tag值获取标签标签
          const tagOption = tagOptions.find(option => option.value === plan.tag);
          return {
            ...plan,
            tagLabel: tagOption ? tagOption.label : '其他',
            remainingAmount: Math.max(0, Number((plan.targetAmount - plan.currentAmount).toFixed(2)))
          };
        })
        .sort((a, b) => Number(b.weight || 0) - Number(a.weight || 0)); // 按权重倒序排列

      const members = plansRes.result.members || [];
      const currentMember = plansRes.result.currentMember;
      const memberLabels = members.length
        ? members.map((member) => `${member.displayName}（${member.roleLabel}）`)
        : ['暂无成员'];

      // 找到当前用户在members数组中的索引
      let currentMemberIndex = 0;
      if (currentMember && members.length > 0) {
        const foundIndex = members.findIndex(member => member._id === currentMember._id);
        if (foundIndex !== -1) {
          currentMemberIndex = foundIndex;
        }
      }

      // 格式化心愿变更记录，添加时间格式化
      const planChanges = (planChangesRes.result.planChanges || []).map(change => ({
        ...change,
        createdAt: this.formatDate(change.createdAt),
        displayText: this.formatChangeDisplay(change)
      }));

      this.setData({
        loading: false,
        plans,
        members,
        memberLabels,
        recentDeposits: statsRes.result.recentDeposits || [],
        planChanges,
        form: {
          ...this.data.form,
          memberIndex: currentMemberIndex
        }
      });
    } catch (error) {
      console.error('加载数据失败', error);
      wx.showToast({ title: '加载失败', icon: 'error' });
      this.setData({ loading: false });
    }
  },

  handleInput(event) {
    const { field } = event.currentTarget.dataset;
    this.setData({
      form: {
        ...this.data.form,
        [field]: event.detail.value
      }
    });
  },

  handleMemberChange(event) {
    const memberIndex = Number(event.detail.value) || 0;
    this.setData({
      form: {
        ...this.data.form,
        memberIndex
      }
    });
  },

  handleTagChange(event) {
    const tagIndex = Number(event.detail.value) || 0;
    this.setData({
      form: {
        ...this.data.form,
        tagIndex
      }
    });
  },

  handleTypeChange(event) {
    const depositType = event.detail.value;
    this.setData({
      form: {
        ...this.data.form,
        depositType
      }
    });
  },

  async handleAllocate() {
    const { form, members } = this.data;
    const amount = Number(form.amount);
    if (!amount || amount <= 0) {
      wx.showToast({ title: '请输入有效金额', icon: 'none' });
      return;
    }

    if (!members.length) {
      wx.showToast({ title: '请先添加成员', icon: 'none' });
      return;
    }

    const member = members[form.memberIndex] || members[0];
    const tag = tagOptions[form.tagIndex].value;

    const loadingTexts = {
      'pool': '存入资金池中',
      'tag': '按标签分配中',
      'plan': '分配中'
    };
    wx.showLoading({ title: loadingTexts[form.depositType] || '分配中', mask: true });
    try {
      let actionType = 'allocateDeposit';
      if (form.depositType === 'pool') {
        actionType = 'depositToPool';
      } else if (form.depositType === 'tag') {
        actionType = 'allocateByTag';
      }

      const { result } = await wx.cloud.callFunction({
        name: 'planService',
        data: {
          action: actionType,
          amount,
          memberId: member._id,
          note: form.note,
          tag
        }
      });

      wx.hideLoading();
      wx.showToast({ title: '存入成功' });
      this.setData({
        allocationResult: {
          totalAmount: result.totalAmount,
          unallocated: result.unallocated,
          allocations: result.allocations || []
        }
      });
      this.handleReset();
      this.loadContext();
    } catch (error) {
      wx.hideLoading();
      console.error('分配失败', error);

      wx.showToast({ title: '分配失败', icon: 'error' });
    }
  },

  handleReset() {
    this.setData({
      form: defaultForm()
    });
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
      this.loadContext();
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
      await this.loadContext();
    } catch (error) {
      console.error('更新存款失败', error);
      wx.showToast({ title: '更新失败', icon: 'error' });
    } finally {
      this.setData({ savingDeposit: false });
    }
  },

  formatDate(dateString) {
    if (!dateString) return '';
    const date = new Date(dateString);
    const now = new Date();
    const diff = now - date;
    const minutes = Math.floor(diff / (1000 * 60));
    const hours = Math.floor(diff / (1000 * 60 * 60));
    const days = Math.floor(diff / (1000 * 60 * 60 * 24));

    if (minutes < 1) return '刚刚';
    if (minutes < 60) return `${minutes}分钟前`;
    if (hours < 24) return `${hours}小时前`;
    if (days < 7) return `${days}天前`;

    return date.toLocaleDateString('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric'
    });
  },

  formatChangeDisplay(change) {
    const { changeType, planName, oldAmount, newAmount } = change;

    if (changeType === 'amount_decrease') {
      return `心愿【${planName}】已存金额从¥${oldAmount}减少到¥${newAmount}（转入资金池）`;
    } else if (changeType === 'target_change') {
      return `心愿【${planName}】目标金额从¥${oldAmount}调整为¥${newAmount}`;
    } else if (changeType === 'fund_transfer') {
      return `从资金池注入¥${Math.abs(newAmount - oldAmount)}到心愿【${planName}】`;
    }

    return change.description || `心愿【${planName}】发生变更`;
  },

  noop() { }
});
