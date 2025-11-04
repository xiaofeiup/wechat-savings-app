Component({
  data: {
    selected: 0,
    color: "#8B9DC3",
    selectedColor: "#667eea",
    list: [
      {
        pagePath: "/pages/plans/plans",
        text: "许个愿",
        iconData: "✨"
      },
      {
        pagePath: "/pages/allocate/allocate",
        text: "存一笔",
        iconData: "💰"
      },
      {
        pagePath: "/pages/dashboard/dashboard",
        text: "成就墙",
        iconData: "🏆"
      },
      {
        pagePath: "/pages/members/members",
        text: "我的",
        iconData: "👤"
      }
    ]
  },
  attached() {
    // 获取当前页面路径并设置对应的tab为选中状态
    const pages = getCurrentPages();
    if (pages.length > 0) {
      const currentPage = pages[pages.length - 1];
      const route = currentPage && currentPage.route;

      if (route) {
        const index = this.data.list.findIndex(item => item.pagePath === `/${route}`);
        if (index !== -1) {
          this.setData({
            selected: index
          });
        }
      }
    }
  },
  methods: {
    switchTab(e) {
      const data = e.currentTarget.dataset;
      const url = data.path;
      wx.switchTab({ url });
      this.setData({
        selected: data.index
      });
    }
  }
});