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

const priorityOptions = [
  { label: '1 - 紧急', value: 1 },
  { label: '2 - 较高', value: 2 },
  { label: '3 - 普通', value: 3 },
  { label: '4 - 较低', value: 4 },
  { label: '5 - 可选', value: 5 }
];

const periodOptions = [
  { label: '每日', value: 'daily' },
  { label: '每周', value: 'weekly' },
  { label: '每月', value: 'monthly' }
];


const tagOptions = [
  { label: '住房', value: 'housing' },
  { label: '电子设备', value: 'electronics' },
  { label: '出行', value: 'travel' },
  { label: '餐饮', value: 'food' },
  { label: '其他', value: 'other' }
];

const defaultForm = (ownerIds = []) => ({
  name: '',
  targetAmount: '',
  currentAmount: '',
  ownerIds,
  note: '',
  deadline: '',
  periodIndex: 0,
  periodicAmount: '',
  weight: '0',  // 默认权重为字符串"0"而不是空字符串
  tagIndex: 0   // 默认标签索引
});

Page({
  data: {
    loading: true,
    plans: [],
    members: [],
    editingPlanId: '',
    form: {
      ...defaultForm([]), // 显式传入空数组
      ownerIds: [] // 确保ownerIds是数组
    },
    periodLabels: periodOptions.map((item) => item.label),
    tagLabels: tagOptions.map((item) => item.label),
    today: new Date().toISOString().split('T')[0]
  },

  onLoad(options) {
    if (options && options.planId) {
      this.setData({ editingPlanId: options.planId });
    }
  },

  onShow() {
    if (app.globalData && app.globalData.editingPlanId) {
      this.setData({ editingPlanId: app.globalData.editingPlanId });
      app.globalData.editingPlanId = '';
    }
    this.loadPlans();

    // 设置自定义TabBar选中状态
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({
        selected: 0
      });
    }
  },

  async loadPlans() {
    this.setData({ loading: true });
    try {
      const householdId = await ensureSession();
      if (!householdId) {
        throw new Error('未能获取家庭编号');
      }

      const { result } = await wx.cloud.callFunction({
        name: 'planService',
        data: { action: 'fetchPlans' }
      });

      const plans = (result.plans || [])
        .map((plan) => ({
          ...plan,
          ownerNames: [...new Set(plan.ownerNames || [])].join('、'), // 前端额外去重，防止重复显示
          tagLabel: tagOptions.find(tag => tag.value === plan.tag)?.label || '其他'
        }))
        .sort((a, b) => Number(b.weight || 0) - Number(a.weight || 0)); // 按权重倒序排列

      const members = result.members || [];
      const defaultOwnerIds = members.map((member) => member._id);

      // 对于非编辑模式，默认选择所有成员；编辑模式下会在 applyEditingPlan 中设置
      let nextForm = this.data.form;
      if (!this.data.editingPlanId) {
        const currentForm = this.data.form;
        nextForm = {
          ...currentForm,
          ownerIds: Array.isArray(currentForm.ownerIds) && currentForm.ownerIds.length ? currentForm.ownerIds : defaultOwnerIds
        };
        console.log('设置默认负责人:', nextForm.ownerIds);
      }

      // 为每个成员计算选中状态
      const membersWithChecked = members.map(member => ({
        ...member,
        checked: nextForm.ownerIds && nextForm.ownerIds.includes(member._id)
      }));

      console.log('成员列表与选中状态:', membersWithChecked);
      console.log('当前ownerIds:', nextForm.ownerIds);

      // 设置数据
      this.setData({
        loading: false,
        plans,
        members: membersWithChecked,
        form: nextForm
      }, () => {
        console.log('初始化完成，最终form.ownerIds:', this.data.form.ownerIds);
        console.log('最终members:', this.data.members);
      });

      if (this.data.editingPlanId) {
        const targetPlan = plans.find((planItem) => planItem._id === this.data.editingPlanId);
        if (targetPlan) {
          this.applyEditingPlan(targetPlan);
        } else {
          this.handleReset();
        }
      }
    } catch (error) {
      console.error('加载心愿失败', error);
      wx.showToast({ title: '加载失败', icon: 'error' });
      this.setData({ loading: false });
    }
  },

  handleInput(event) {
    const { field } = event.currentTarget.dataset;
    const value = event.detail.value;
    const newForm = {
      ...this.data.form,
      [field]: value
    };

    // 自动计算周期存钱建议
    if (field === 'targetAmount' || field === 'currentAmount') {
      const suggestion = this.calculatePeriodSuggestion(newForm);
      newForm.periodSuggestion = suggestion;
    }

    this.setData({ form: newForm });
  },

  calculatePeriodSuggestion(form) {
    const target = Number(form.targetAmount || 0);
    const current = Number(form.currentAmount || 0);
    const remaining = target - current;

    if (!form.deadline || remaining <= 0) {
      return '';
    }

    const deadline = new Date(form.deadline);
    const now = new Date();
    const daysLeft = Math.ceil((deadline - now) / (1000 * 60 * 60 * 24));

    if (daysLeft <= 0) {
      return '期限已过';
    }

    const period = periodOptions[form.periodIndex]?.value || 'monthly';
    let suggestion = '';

    switch (period) {
      case 'daily':
        const dailyAmount = (remaining / daysLeft).toFixed(2);
        suggestion = `建议每日存入：¥${dailyAmount}`;
        break;
      case 'weekly':
        const weeksLeft = Math.ceil(daysLeft / 7);
        const weeklyAmount = (remaining / weeksLeft).toFixed(2);
        suggestion = `建议每周存入：¥${weeklyAmount}`;
        break;
      case 'monthly':
        const monthsLeft = Math.ceil(daysLeft / 30);
        const monthlyAmount = (remaining / monthsLeft).toFixed(2);
        suggestion = `建议每月存入：¥${monthlyAmount}`;
        break;
    }

    return suggestion;
  },


  handleOwnerChange(event) {
    const ownerIds = event.detail.value || [];
    console.log('负责人选择变更:', ownerIds);
    console.log('当前form数据:', this.data.form);

    // 更新form数据
    const newForm = {
      ...this.data.form,
      ownerIds: ownerIds
    };

    // 更新成员的选中状态
    const updatedMembers = this.data.members.map(member => ({
      ...member,
      checked: ownerIds.includes(member._id)
    }));

    this.setData({
      form: newForm,
      members: updatedMembers
    }, () => {
      console.log('setData完成，当前form.ownerIds:', this.data.form.ownerIds);
      console.log('更新后的members选中状态:', this.data.members.map(m => ({id: m._id, name: m.displayName, checked: m.checked})));
    });
  },

  handleDeadlineChange(event) {
    const deadline = event.detail.value;
    const newForm = {
      ...this.data.form,
      deadline
    };
    const suggestion = this.calculatePeriodSuggestion(newForm);
    this.setData({
      form: {
        ...newForm,
        periodSuggestion: suggestion
      }
    });
  },

  handlePeriodChange(event) {
    const periodIndex = Number(event.detail.value) || 0;
    const newForm = {
      ...this.data.form,
      periodIndex
    };
    const suggestion = this.calculatePeriodSuggestion(newForm);
    this.setData({
      form: {
        ...newForm,
        periodSuggestion: suggestion
      }
    });
  },


  handleTagChange(event) {
    const tagIndex = Number(event.detail.value) || 0;
    this.setData({
      form: {
        ...this.data.form,
        tagIndex: tagIndex
      }
    });
  },

  async handleSubmit() {
    const { form, editingPlanId, members } = this.data;
    const trimmedName = form.name.trim();
    if (!trimmedName) {
      wx.showToast({ title: '请输入心愿名称', icon: 'none' });
      return;
    }

    const targetAmount = Number(form.targetAmount);
    if (!targetAmount || targetAmount <= 0) {
      wx.showToast({ title: '目标金额需大于0', icon: 'none' });
      return;
    }

    const currentAmount = Number(form.currentAmount || 0);
    const ownerIds = form.ownerIds.length ? form.ownerIds : members.map((member) => member._id);
    const period = periodOptions[form.periodIndex].value;
    const tag = tagOptions[form.tagIndex].value;
    const periodicAmount = Number(form.periodicAmount || 0);
    const weight = Number(form.weight || 0);

    // 验证权重
    if (weight < 0 || weight > 100) {
      wx.showToast({ title: '权重必须在0-100之间', icon: 'none' });
      return;
    }

    wx.showLoading({ title: editingPlanId ? '保存中' : '创建中', mask: true });
    try {
      await wx.cloud.callFunction({
        name: 'planService',
        data: {
          action: 'upsertPlan',
          plan: {
            _id: editingPlanId,
            name: trimmedName,
            targetAmount,
            currentAmount,
            ownerIds,
            note: form.note,
            deadline: form.deadline,
            period,
            periodicAmount,
            tag,
            weight
          }
        }
      });

      wx.showToast({ title: editingPlanId ? '已更新' : '已添加' });
      this.handleReset();
      this.loadPlans();
    } catch (error) {
      console.error('保存失败', error);
      wx.showToast({ title: '保存失败', icon: 'error' });
    } finally {
      wx.hideLoading();
    }
  },

  handleReset() {
    const defaultOwnerIds = this.data.members.map((member) => member._id);

    // 更新成员的选中状态 - 重置时默认选择所有成员
    const updatedMembers = this.data.members.map(member => ({
      ...member,
      checked: true
    }));

    this.setData({
      form: defaultForm(defaultOwnerIds), // 重置时默认选择所有成员
      editingPlanId: '',
      members: updatedMembers
    });

    // 滚动到表单顶部
    wx.pageScrollTo({
      selector: '#form-section',
      duration: 300
    });
  },

  handleAdjust(event) {
    const { plan } = event.detail;
    this.applyEditingPlan(plan);
  },

  applyEditingPlan(plan) {
    const periodIndex = Math.max(0, periodOptions.findIndex((item) => item.value === plan.period));
    const tagIndex = Math.max(0, tagOptions.findIndex((item) => item.value === plan.tag));

    // 确保 ownerIds 是数组格式，如果没有则默认为空数组
    let ownerIds = [];
    console.log('原始plan.ownerIds:', plan.ownerIds, typeof plan.ownerIds);

    if (Array.isArray(plan.ownerIds)) {
      ownerIds = plan.ownerIds;
    } else if (plan.ownerIds) {
      // 如果是字符串或其他格式，尝试转换为数组
      ownerIds = [plan.ownerIds];
    }

    // 如果还是空数组，使用所有成员作为默认值
    if (ownerIds.length === 0) {
      ownerIds = this.data.members.map(member => member._id);
    }

    console.log('编辑心愿设置负责人:', ownerIds);

    // 更新成员的选中状态
    const updatedMembers = this.data.members.map(member => ({
      ...member,
      checked: ownerIds.includes(member._id)
    }));

    this.setData({
      editingPlanId: plan._id,
      form: {
        name: plan.name,
        targetAmount: plan.targetAmount,
        currentAmount: plan.currentAmount,
        ownerIds: ownerIds,
        note: plan.note || '',
        deadline: plan.deadline || '',
        periodIndex,
        periodicAmount: plan.periodicAmount || '',
        tagIndex,
        weight: plan.weight ? String(plan.weight) : '0'
      },
      members: updatedMembers
    });
    console.log('编辑后的form:', this.data.form);
    console.log('编辑后的members选中状态:', updatedMembers.map(m => ({id: m._id, name: m.displayName, checked: m.checked})));

    // 自动滚动到表单区域
    wx.pageScrollTo({
      selector: '#form-section',
      duration: 300
    });
  },

  async handleDelete(event) {
    const { plan } = event.detail;
    const { confirm } = await new Promise((resolve) => {
      wx.showModal({
        title: '删除心愿',
        content: `确认删除【${plan.name}】吗？`,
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
      this.loadPlans();
    } catch (error) {
      console.error('删除失败', error);
      wx.showToast({ title: '删除失败', icon: 'error' });
    }
  }
});
