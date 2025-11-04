Component({
  properties: {
    plan: {
      type: Object,
      value: {},
      observer(value) {
        if (!value) {
          return;
        }
        const target = Number(value.targetAmount) || 0;
        const current = Number(value.currentAmount) || 0;
        const progress = target === 0 ? 0 : Math.min(100, Math.round((current / target) * 100));
        const remainingAmount = Math.max(0, Number((target - current).toFixed(2)));
        this.setData({ progress, remainingAmount });
      }
    }
  },

  data: {
    progress: 0,
    remainingAmount: 0
  },

  methods: {
    onAdjust() {
      this.triggerEvent('adjust', { plan: this.data.plan });
    },

    onDelete() {
      this.triggerEvent('delete', { plan: this.data.plan });
    }
  }
});
