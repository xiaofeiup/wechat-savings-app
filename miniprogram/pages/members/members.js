const app = getApp();
const { fetchHouseholdTags } = require('../../utils/tag-helper');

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

const roleOptions = [
  { label: '存钱人', value: 'saver' },
  { label: '支取人', value: 'withdrawer' },
  { label: '双重角色', value: 'both' }
];

const defaultForm = () => ({
  displayName: '',
  roleIndex: 0
});

const enrichResetRequest = (request, currentMemberId) => {
  if (!request) {
    return null;
  }

  const approvals = Array.isArray(request.approvals) ? request.approvals : [];
  const pendingMembers = Array.isArray(request.pendingMembers) ? request.pendingMembers : [];
  const hasApproved = approvals.some((item) => item.memberId === currentMemberId);

  return {
    ...request,
    hasApprovedByMe: hasApproved,
    isInitiator: request.requestedBy === currentMemberId,
    awaitingCount: pendingMembers.length
  };
};

Page({
  data: {
    loading: true,
    members: [],
    householdId: '',
    profile: {
      _id: '',
      displayName: ''
    },
    joinCode: '',
    form: defaultForm(),
    roleLabels: roleOptions.map((item) => item.label),
    // 标签管理相关
    tagStats: [],
    showTagManagement: false,
    showTagForm: false,
    managedTags: [],
    tagForm: {
      label: ''
    },
    editingTag: null,
    savingTag: false,
    // 心愿标签编辑相关
    showPlanTagForm: false,
    editingPlan: null,
    availableTags: [],
    selectedTagIndex: 0,
    savingPlanTag: false,
    // 重置流程相关
    resetRequest: null,
    resetLoading: false,
    initiatingReset: false,
    approvingReset: false,
    cancelingReset: false
  },

  async fetchResetStatus() {
    try {
      this.setData({ resetLoading: true });
      await ensureSession();
      const { result } = await wx.cloud.callFunction({
        name: 'planService',
        data: { action: 'getResetStatus' }
      });

      const currentMemberId = this.data.profile.memberId;
      const request = enrichResetRequest(result.request || null, currentMemberId);

      this.setData({
        resetRequest: request,
        resetLoading: false
      });
    } catch (error) {
      console.error('获取重置状态失败', error);
      this.setData({ resetLoading: false });
    }
  },

  async initiateReset() {
    if (this.data.initiatingReset) {
      return;
    }

    const { confirm } = await new Promise((resolve) => {
      wx.showModal({
        title: '发起重置申请',
        content: '将发起重置申请，需全体成员同意后才会清除所有心愿和存款记录。确定继续吗？',
        confirmText: '发起',
        confirmColor: '#ff4d4f',
        success: resolve,
        fail: () => resolve({ confirm: false })
      });
    });

    if (!confirm) {
      return;
    }

    this.setData({ initiatingReset: true });

    try {
      const { result } = await wx.cloud.callFunction({
        name: 'planService',
        data: { action: 'requestReset' }
      });

      const currentMemberId = this.data.profile.memberId;
      const request = enrichResetRequest(result.request || null, currentMemberId);

      this.setData({
        resetRequest: request
      });

      if (result.autoCleared) {
        try {
          await wx.clearStorage();
        } catch (error) {
          console.warn('清除本地缓存失败', error);
        }
        wx.showToast({ title: '数据已重置', icon: 'success' });
        this.loadMembers();
        this.loadTagData();
      } else {
        wx.showToast({ title: '已发起，等待确认', icon: 'none' });
      }
    } catch (error) {
      console.error('发起重置失败', error);
      wx.showToast({ title: error.message || '发起失败', icon: 'error' });
    } finally {
      this.setData({ initiatingReset: false });
      this.fetchResetStatus();
    }
  },

  async approveReset() {
    const { resetRequest, approvingReset } = this.data;
    if (approvingReset || !resetRequest || resetRequest.status !== 'pending') {
      return;
    }

    if (resetRequest.hasApprovedByMe) {
      wx.showToast({ title: '你已确认，等待其他成员', icon: 'none' });
      return;
    }

    const { confirm } = await new Promise((resolve) => {
      wx.showModal({
        title: '确认重置',
        content: '确认同意清除所有心愿和存款记录吗？此操作完成后无法撤销。',
        confirmText: '同意',
        confirmColor: '#ff4d4f',
        success: resolve,
        fail: () => resolve({ confirm: false })
      });
    });

    if (!confirm) {
      return;
    }

    this.setData({ approvingReset: true });

    try {
      const { result } = await wx.cloud.callFunction({
        name: 'planService',
        data: { action: 'approveReset' }
      });

      const currentMemberId = this.data.profile.memberId;
      const request = enrichResetRequest(result.request || null, currentMemberId);

      this.setData({
        resetRequest: request
      });

      if (result.autoCleared) {
        try {
          await wx.clearStorage();
        } catch (error) {
          console.warn('清除本地缓存失败', error);
        }
        wx.showToast({ title: '数据已重置', icon: 'success' });
        this.loadMembers();
        this.loadTagData();
      } else {
        wx.showToast({ title: '已确认', icon: 'success' });
      }
    } catch (error) {
      console.error('确认重置失败', error);
      wx.showToast({ title: error.message || '确认失败', icon: 'error' });
    } finally {
      this.setData({ approvingReset: false });
      this.fetchResetStatus();
    }
  },

  async cancelReset() {
    const { resetRequest, cancelingReset } = this.data;
    if (cancelingReset || !resetRequest || resetRequest.status !== 'pending') {
      return;
    }

    if (!resetRequest.isInitiator) {
      wx.showToast({ title: '只有发起人可以取消', icon: 'none' });
      return;
    }

    const { confirm } = await new Promise((resolve) => {
      wx.showModal({
        title: '取消重置申请',
        content: '确定要取消当前的重置申请吗？',
        confirmText: '取消申请',
        success: resolve,
        fail: () => resolve({ confirm: false })
      });
    });

    if (!confirm) {
      return;
    }

    this.setData({ cancelingReset: true });

    try {
      const { result } = await wx.cloud.callFunction({
        name: 'planService',
        data: { action: 'cancelReset' }
      });

      const currentMemberId = this.data.profile.memberId;
      const request = enrichResetRequest(result.request || null, currentMemberId);

      this.setData({
        resetRequest: request
      });

      wx.showToast({ title: '已取消重置申请', icon: 'none' });
    } catch (error) {
      console.error('取消重置失败', error);
      wx.showToast({ title: error.message || '取消失败', icon: 'error' });
    } finally {
      this.setData({ cancelingReset: false });
      this.fetchResetStatus();
    }
  },
  onShow() {
    this.loadMembers();
    this.loadTagData();

    // 设置自定义TabBar选中状态
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({
        selected: 3
      });
    }
  },

  async loadMembers() {
    this.setData({ loading: true });
    try {
      await ensureSession();
      const { result } = await wx.cloud.callFunction({
        name: 'planService',
        data: { action: 'fetchMembers' }
      });

      this.setData({
        loading: false,
        members: result.members || [],
        householdId: result.householdId,
        profile: result.profile || this.data.profile
      });
      this.fetchResetStatus();
    } catch (error) {
      console.error('加载成员失败', error);
      wx.showToast({ title: '加载失败', icon: 'error' });
      this.setData({ loading: false });
    }
  },

  // 加载标签数据
  async loadTagData() {
    try {
      const [plansRes, tagOptions] = await Promise.all([
        wx.cloud.callFunction({
          name: 'planService',
          data: { action: 'fetchPlans' }
        }),
        fetchHouseholdTags()
      ]);

      const plans = plansRes.result.plans || [];

      const tagStats = tagOptions.map(tag => {
        const tagPlans = plans.filter(plan => plan.tag === tag.value);
        const totalAmount = tagPlans.reduce((sum, plan) => sum + Number(plan.currentAmount || 0), 0);
        const targetAmount = tagPlans.reduce((sum, plan) => sum + Number(plan.targetAmount || 0), 0);
        const completionRate = targetAmount > 0 ? Math.round((totalAmount / targetAmount) * 100) : 0;

        return {
          tagValue: tag.value,
          tagLabel: tag.label,
          planCount: tagPlans.length,
          totalAmount: totalAmount.toFixed(2),
          completionRate
        };
      }).sort((a, b) => b.planCount - a.planCount);

      const managedTags = tagOptions.map(tag => {
        const tagPlans = plans.filter(plan => plan.tag === tag.value);
        const totalAmount = tagPlans.reduce((sum, plan) => sum + Number(plan.currentAmount || 0), 0);

        return {
          value: tag.value,
          label: tag.label,
          planCount: tagPlans.length,
          totalAmount: totalAmount.toFixed(2),
          plans: tagPlans,
          isDefault: !!tag.isDefault
        };
      });

      this.setData({
        tagStats,
        managedTags
      });
    } catch (error) {
      console.error('加载标签数据失败', error);
    }
  },

  handleProfileInput(event) {
    this.setData({
      profile: {
        ...this.data.profile,
        displayName: event.detail.value
      }
    });
  },

  async handleSaveProfile() {
    const name = this.data.profile.displayName.trim();
    if (!name) {
      wx.showToast({ title: '请输入昵称', icon: 'none' });
      return;
    }
    try {
      await wx.cloud.callFunction({
        name: 'planService',
        data: { action: 'updateProfile', displayName: name }
      });
      wx.showToast({ title: '已保存' });
      this.loadMembers();
    } catch (error) {
      console.error('保存昵称失败', error);
      wx.showToast({ title: '保存失败', icon: 'error' });
    }
  },

  handleJoinCodeInput(event) {
    this.setData({ joinCode: event.detail.value });
  },

  async handleJoinHousehold() {
    const code = this.data.joinCode.trim();
    if (!code) {
      wx.showToast({ title: '请输入代码', icon: 'none' });
      return;
    }

    try {
      await wx.cloud.callFunction({
        name: 'planService',
        data: { action: 'joinHousehold', householdId: code }
      });
      wx.showToast({ title: '已加入' });
      this.setData({ joinCode: '' });
      this.loadMembers();
    } catch (error) {
      console.error('加入失败', error);
      wx.showToast({ title: '加入失败', icon: 'error' });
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

  handleRoleChange(event) {
    const roleIndex = Number(event.detail.value) || 0;
    this.setData({
      form: {
        ...this.data.form,
        roleIndex
      }
    });
  },

  async handleAddMember() {
    const { form } = this.data;
    const name = form.displayName.trim();
    if (!name) {
      wx.showToast({ title: '请输入成员名称', icon: 'none' });
      return;
    }

    const role = roleOptions[form.roleIndex].value;

    try {
      await wx.cloud.callFunction({
        name: 'planService',
        data: { action: 'addMember', displayName: name, role }
      });
      wx.showToast({ title: '已添加' });
      this.handleReset();
      this.loadMembers();
    } catch (error) {
      console.error('添加失败', error);
      wx.showToast({ title: '添加失败', icon: 'error' });
    }
  },

  handleReset() {
    this.setData({ form: defaultForm() });
  },

  async handleRemove(event) {
    const memberId = event.currentTarget.dataset.id;
    if (!memberId) {
      return;
    }

    const { confirm } = await new Promise((resolve) => {
      wx.showModal({
        title: '移除成员',
        content: '确定移除此成员吗？',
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
        data: { action: 'removeMember', memberId }
      });
      wx.showToast({ title: '已移除' });
      this.loadMembers();
    } catch (error) {
      console.error('移除失败', error);
      wx.showToast({ title: '移除失败', icon: 'error' });
    }
  },

  // 复制团队代码
  copyCode() {
    wx.setClipboardData({
      data: this.data.householdId,
      success: () => {
        wx.showToast({ title: '已复制到剪贴板' });
      },
      fail: () => {
        wx.showToast({ title: '复制失败', icon: 'error' });
      }
    });
  },

  // 显示关于页面
  showAbout() {
    wx.showModal({
      title: '关于心愿存钱',
      content: '心愿存钱助手 v1.0\n\n帮助你和家人朋友一起实现储蓄目标，让存钱变得更有趣！',
      showCancel: false,
      confirmText: '知道了'
    });
  },

  // 显示帮助
  showHelp() {
    wx.showModal({
      title: '使用帮助',
      content: '1. 在"许个愿"中设定你的储蓄目标\n2. 在"存一笔"中记录每次存款\n3. 在"成就墙"中查看进度和数据\n4. 邀请好友加入团队一起存钱',
      showCancel: false,
      confirmText: '明白了'
    });
  },

  // 清除缓存
  async clearData() {
    const { confirm } = await new Promise((resolve) => {
      wx.showModal({
        title: '清除缓存',
        content: '确定要清除所有缓存数据吗？此操作不会影响云端数据。',
        confirmColor: '#ff4d4f',
        success: resolve,
        fail: () => resolve({ confirm: false })
      });
    });

    if (!confirm) {
      return;
    }

    try {
      await wx.clearStorage();
      wx.showToast({ title: '缓存已清除' });
    } catch (error) {
      wx.showToast({ title: '清除失败', icon: 'error' });
    }
  },

  // 标签管理相关方法
  showTagManagement() {
    this.setData({ showTagManagement: true });
  },

  closeTagManagement() {
    this.setData({ showTagManagement: false });
  },

  showAddTagForm() {
    this.setData({
      showTagForm: true,
      editingTag: null,
      tagForm: {
        label: ''
      }
    });
  },

  editTag(event) {
    const { tag } = event.currentTarget.dataset;
    if (!tag || tag.isDefault) {
      wx.showToast({ title: '默认标签不能编辑', icon: 'none' });
      return;
    }

    this.setData({
      showTagForm: true,
      editingTag: tag,
      tagForm: {
        label: tag.label
      }
    });
  },

  closeTagForm() {
    if (this.data.savingTag) return;
    this.setData({
      showTagForm: false,
      editingTag: null,
      tagForm: {
        label: ''
      }
    });
  },

  handleTagFormInput(event) {
    const { field } = event.currentTarget.dataset;
    if (!field) return;

    const value = event.detail.value;

    this.setData({
      [`tagForm.${field}`]: value
    });
  },

  async submitTagForm() {
    if (this.data.savingTag) return;

    const { tagForm, editingTag, managedTags } = this.data;
    const labelTrimmed = tagForm.label.trim();

    if (!labelTrimmed) {
      wx.showToast({ title: '请输入标签名称', icon: 'none' });
      return;
    }

    // 检查标签名称是否重复
    const existingTag = managedTags.find(tag =>
      tag.label === labelTrimmed &&
      (!editingTag || tag.value !== editingTag.value)
    );

    if (existingTag) {
      wx.showToast({ title: '标签名称已存在', icon: 'none' });
      return;
    }

    this.setData({ savingTag: true });

    try {
      if (editingTag) {
        await wx.cloud.callFunction({
          name: 'planService',
          data: {
            action: 'updateTag',
            tag: {
              label: labelTrimmed,
              value: editingTag.value,
              originalValue: editingTag.value
            }
          }
        });
      } else {
        await wx.cloud.callFunction({
          name: 'planService',
          data: {
            action: 'createTag',
            tag: {
              label: labelTrimmed,
              value: `custom_${Date.now()}`
            }
          }
        });
      }

      wx.showToast({ title: editingTag ? '标签已更新' : '标签已创建' });

      this.setData({
        showTagForm: false,
        editingTag: null,
        tagForm: {
          label: ''
        }
      });

      await this.loadTagData();
    } catch (error) {
      console.error('保存标签失败', error);
      wx.showToast({ title: '保存失败', icon: 'error' });
    } finally {
      this.setData({ savingTag: false });
    }
  },

  async deleteTag(event) {
    const { tag } = event.currentTarget.dataset;
    if (!tag || tag.isDefault) {
      wx.showToast({ title: '默认标签不能删除', icon: 'none' });
      return;
    }

    if (tag.planCount > 0) {
      wx.showToast({ title: '该标签下还有心愿，无法删除', icon: 'none' });
      return;
    }

    const { confirm } = await new Promise((resolve) => {
      wx.showModal({
        title: '删除标签',
        content: `确定删除标签"${tag.label}"吗？`,
        confirmColor: '#ff4d4f',
        success: resolve,
        fail: () => resolve({ confirm: false })
      });
    });

    if (!confirm) return;

    try {
      await wx.cloud.callFunction({
        name: 'planService',
        data: {
          action: 'deleteTag',
          tagValue: tag.value
        }
      });

      wx.showToast({ title: '标签已删除' });
      await this.loadTagData();
    } catch (error) {
      console.error('删除标签失败', error);
      wx.showToast({ title: error.message || '删除失败', icon: 'error' });
    }
  },

  // 编辑心愿标签
  editPlanTag(event) {
    const { plan } = event.currentTarget.dataset;
    if (!plan) return;

    // 获取所有可用标签
    const availableTags = this.data.managedTags.map(tag => ({
      value: tag.value,
      label: tag.label
    }));

    // 找到当前标签的索引
    const currentTagIndex = availableTags.findIndex(tag => tag.value === plan.tag);

    this.setData({
      showPlanTagForm: true,
      editingPlan: plan,
      availableTags,
      selectedTagIndex: currentTagIndex >= 0 ? currentTagIndex : 0
    });
  },

  // 关闭心愿标签编辑框
  closePlanTagForm() {
    if (this.data.savingPlanTag) return;
    this.setData({
      showPlanTagForm: false,
      editingPlan: null,
      availableTags: [],
      selectedTagIndex: 0
    });
  },

  // 标签选择改变
  handleTagChange(event) {
    const selectedTagIndex = Number(event.detail.value) || 0;
    this.setData({ selectedTagIndex });
  },

  // 提交心愿标签修改
  async submitPlanTagChange() {
    if (this.data.savingPlanTag) return;

    const { editingPlan, availableTags, selectedTagIndex } = this.data;
    const newTag = availableTags[selectedTagIndex];

    if (!newTag || newTag.value === editingPlan.tag) {
      wx.showToast({ title: '请选择不同的标签', icon: 'none' });
      return;
    }

    this.setData({ savingPlanTag: true });

    try {
      // 使用upsertPlan action更新心愿标签
      const updatedPlan = {
        ...editingPlan,
        tag: newTag.value
      };

      await wx.cloud.callFunction({
        name: 'planService',
        data: {
          action: 'upsertPlan',
          plan: updatedPlan
        }
      });

      wx.showToast({ title: '标签已修改' });

      this.setData({
        showPlanTagForm: false,
        editingPlan: null,
        availableTags: [],
        selectedTagIndex: 0
      });

      // 重新加载数据
      this.loadTagData();
    } catch (error) {
      console.error('修改心愿标签失败', error);
      wx.showToast({ title: '修改失败', icon: 'error' });
    } finally {
      this.setData({ savingPlanTag: false });
    }
  },

  noop() {
    // 防止模态框点击穿透
  }
});
