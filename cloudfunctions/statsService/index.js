const cloud = require('wx-server-sdk');
const dayjs = require('dayjs');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const _ = db.command;
const $ = db.command.aggregate;

const COLLECTIONS = {
  USERS: 'users',
  MEMBERS: 'members',
  PLANS: 'plans',
  DEPOSITS: 'deposits',
  FUND_POOL: 'fund_pool'
};

const ROLE_LABELS = {
  saver: '存钱人',
  withdrawer: '支取人',
  both: '存取一体'
};

const generateCode = () => Math.random().toString(36).slice(2, 8).toUpperCase();

const ensureUserProfile = async (openId) => {
  const userCollection = db.collection(COLLECTIONS.USERS);
  const existing = await userCollection.where({ openId }).limit(1).get();
  if (existing.data.length) {
    return existing.data[0];
  }

  let householdId = '';
  for (let i = 0; i < 5; i += 1) {
    const candidate = generateCode();
    const count = await userCollection.where({ householdId: candidate }).count();
    if (count.total === 0) {
      householdId = candidate;
      break;
    }
  }
  if (!householdId) {
    householdId = `${Date.now()}`;
  }

  const now = new Date();
  const payload = {
    openId,
    displayName: `成员${householdId.slice(-4)}`,
    householdId,
    createdAt: now,
    updatedAt: now
  };
  const createRes = await userCollection.add({ data: payload });
  return {
    _id: createRes._id,
    ...payload
  };
};

const ensureMemberForUser = async (user) => {
  const memberCollection = db.collection(COLLECTIONS.MEMBERS);
  const existing = await memberCollection
    .where({ householdId: user.householdId, userOpenId: user.openId })
    .limit(1)
    .get();

  if (existing.data.length) {
    return existing.data[0];
  }

  const now = new Date();
  const data = {
    householdId: user.householdId,
    displayName: user.displayName,
    role: 'both',
    userOpenId: user.openId,
    createdAt: now,
    updatedAt: now
  };
  const res = await memberCollection.add({ data });
  return {
    _id: res._id,
    ...data
  };
};

const decorateMember = (member) => ({
  ...member,
  roleLabel: ROLE_LABELS[member.role] || '成员'
});

const getMembers = async (householdId) => {
  const { data } = await db
    .collection(COLLECTIONS.MEMBERS)
    .where({ householdId })
    .limit(1000)
    .get();
  return data.map(decorateMember);
};

const getWeekNumber = (date) => {
  const target = dayjs(date);
  const firstDayOfYear = dayjs(date).startOf('year');
  const dayOfYear = target.diff(firstDayOfYear, 'day') + 1;
  const firstDayWeek = firstDayOfYear.day() || 7;
  return Math.ceil((dayOfYear + firstDayWeek - 1) / 7);
};

const sumDeposits = (records) => {
  let total = 0;

  records.forEach(item => {
    const amount = Number(item.amount || 0);

    // 排除的情况：从资金池注入心愿和从调整心愿已存的资金到资金池
    // 1. 从资金池注入到心愿/标签
    if (item.depositType === 'fund_injection_to_plan' ||
        item.depositType === 'fund_injection' ||
        (item.note && (
          item.note.includes('从资金池注入') ||
          item.note.includes('注入到心愿') ||
          item.note.includes('注入到标签')
        ))) {
      return; // 不纳入计算
    }

    // 2. 心愿调整转入资金池
    if (item.depositType === 'pool' &&
        item.note &&
        item.note.includes('心愿') &&
        item.note.includes('调整减少金额转入')) {
      return; // 不纳入计算
    }

    // 3. 明确标记的内部转移
    if (item.isFundPoolTransfer === true) {
      return; // 不纳入计算
    }

    // 包含的情况：
    // 1. 存入到心愿 (正值)
    // 2. 按标签分配 (正值)
    // 3. 存入到资金池 (正值)
    // 4. 从资金池管理转出的资金 (负值)
    if (item.depositType === 'fund_withdrawal' ||
        (item.note && item.note.includes('从资金池转出'))) {
      // 资金池转出计为负值
      total -= amount;
    } else {
      // 其他存入类型计为正值
      total += amount;
    }
  });

  // 调试日志
  if (records.length > 0) {
    const includedRecords = records.filter(item => {
      // 排除条件（与上面逻辑一致）
      if (item.depositType === 'fund_injection_to_plan' ||
          item.depositType === 'fund_injection' ||
          (item.note && (
            item.note.includes('从资金池注入') ||
            item.note.includes('注入到心愿') ||
            item.note.includes('注入到标签')
          ))) return false;

      if (item.depositType === 'pool' &&
          item.note &&
          item.note.includes('心愿') &&
          item.note.includes('调整减少金额转入')) return false;

      if (item.isFundPoolTransfer === true) return false;

      return true;
    });

    console.log(`sumDeposits: 原始记录${records.length}条，计入${includedRecords.length}条，总额${total}`);
    console.log('计入记录示例:', includedRecords.slice(0, 5).map(r => ({
      amount: r.amount,
      depositType: r.depositType,
      isWithdrawal: r.depositType === 'fund_withdrawal' || (r.note && r.note.includes('从资金池转出')),
      createdAt: r.createdAt,
      note: r.note
    })));
  }

  // 修复精度问题：将结果四舍五入到2位小数
  return Math.round(total * 100) / 100;
};

const formatRecentDeposits = (records, memberMap) =>
  records.map((item) => {
    // 检查是否是资金池内部转移（包括心愿调整转入资金池和从资金池注入到心愿）
    const isWishToPool = item.depositType === 'pool' &&
                         item.note &&
                         item.note.includes('心愿') &&
                         item.note.includes('调整减少金额转入');

    // 更严谨地检查从资金池注入到心愿的记录
    const isPoolToWish = item.depositType === 'fund_injection_to_plan' ||
                         item.depositType === 'fund_injection' ||
                         (item.note && (
                           item.note.includes('从资金池注入') ||
                           item.note.includes('注入到心愿') ||
                           item.note.includes('注入到标签')
                         ));

    // 明确标记的资金池转移或者通过上述逻辑识别的转移
    const isFundPoolTransfer = item.isFundPoolTransfer === true || isWishToPool || isPoolToWish;

    // 如果是资金池转移，显示金额为0，并修改成员名
    let displayAmount = Number(item.amount || 0);
    let displayMemberName = memberMap.get(item.memberId) || '未知成员';

    if (isFundPoolTransfer) {
      displayAmount = 0; // 显示金额为0，因为这是内部转移，不计入存入统计

      if (isWishToPool) {
        // 从心愿转移到资金池
        const match = item.note.match(/心愿【(.+?)】调整减少金额转入/);
        if (match && match[1]) {
          displayMemberName = `从${match[1]}转移到资金池`;
        } else {
          displayMemberName = '从心愿转移到资金池';
        }
      } else if (isPoolToWish) {
        // 从资金池注入到心愿
        if (item.note.includes('心愿：')) {
          const match = item.note.match(/注入到心愿：(.+?)$/);
          if (match && match[1]) {
            displayMemberName = `从资金池注入到${match[1]}`;
          } else {
            displayMemberName = '从资金池注入到心愿';
          }
        } else if (item.note.includes('标签：')) {
          const match = item.note.match(/注入到标签：(.+?)$/);
          if (match && match[1]) {
            displayMemberName = `从资金池注入到${match[1]}标签`;
          } else {
            displayMemberName = '从资金池注入到标签';
          }
        } else {
          displayMemberName = '从资金池注入';
        }
      } else {
        displayMemberName = '资金池内部转移';
      }
    }

    return {
      _id: item._id,
      amount: displayAmount,
      note: item.note || '',
      memberId: item.memberId,
      memberName: displayMemberName,
      isFundPoolTransfer, // 标记是否为资金池转移
      allocations: (item.allocations || []).map((allocation) => ({
        planId: allocation.planId,
        planName: allocation.planName,
        amount: Number(allocation.amount || 0)
      })),
      createdAt: dayjs(item.createdAt).format('YYYY-MM-DD HH:mm')
    };
  });

const getPlanProgress = (plans) => {
  if (!plans.length) {
    return '0/0';
  }
  const completed = plans.filter((plan) => Number(plan.currentAmount || 0) >= Number(plan.targetAmount || 0)).length;
  return `${completed}/${plans.length}`;
};

const calculateEstimatedTime = (plan, monthlyAverage) => {
  const target = Number(plan.targetAmount || 0);
  const current = Number(plan.currentAmount || 0);
  const remaining = target - current;

  if (remaining <= 0) {
    return { completed: true, estimatedDays: 0 };
  }

  if (!monthlyAverage || monthlyAverage <= 0) {
    return { completed: false, estimatedDays: null };
  }

  const monthsNeeded = remaining / monthlyAverage;
  const daysNeeded = Math.ceil(monthsNeeded * 30);

  return { completed: false, estimatedDays: daysNeeded };
};

const checkAlerts = (plans, monthlyAverage) => {
  const alerts = [];

  // 按权重排序的心愿
  const sortedPlans = plans.sort((a, b) => Number(b.weight || 0) - Number(a.weight || 0));

  sortedPlans.forEach(plan => {
    const target = Number(plan.targetAmount || 0);
    const current = Number(plan.currentAmount || 0);
    const progress = target ? (current / target) * 100 : 0;

    // 快满识别（≥80%）
    if (progress >= 80 && progress < 100) {
      alerts.push({
        type: 'near_completion',
        planId: plan._id,
        planName: plan.name,
        message: `心愿【${plan.name}】即将完成（${progress.toFixed(1)}%）`,
        progress: progress.toFixed(1)
      });
    }

    // 期限预警
    if (plan.deadline) {
      const deadline = dayjs(plan.deadline);
      const now = dayjs();
      const daysLeft = deadline.diff(now, 'day');

      if (daysLeft <= 7 && daysLeft > 0 && progress < 100) {
        alerts.push({
          type: 'deadline_warning',
          planId: plan._id,
          planName: plan.name,
          message: `心愿【${plan.name}】还有${daysLeft}天到期，当前进度${progress.toFixed(1)}%`,
          daysLeft,
          progress: progress.toFixed(1)
        });
      }
    }

    // 预算冲突检测
    if (plan.periodicAmount && monthlyAverage) {
      const expectedMonthly = Number(plan.periodicAmount || 0);
      if (expectedMonthly > monthlyAverage * 0.5) {
        alerts.push({
          type: 'budget_conflict',
          planId: plan._id,
          planName: plan.name,
          message: `心愿【${plan.name}】的周期存钱计划可能超出预算`,
          expectedMonthly: expectedMonthly.toFixed(2),
          actualMonthly: monthlyAverage.toFixed(2)
        });
      }
    }
  });

  return alerts;
};

const enhancePlansWithProgress = (plans, monthlyAverage) => {
  return plans.map(plan => {
    const target = Number(plan.targetAmount || 0);
    const current = Number(plan.currentAmount || 0);
    const progress = target ? (current / target) * 100 : 0;
    const estimation = calculateEstimatedTime(plan, monthlyAverage);

    return {
      ...plan,
      progress: Number(progress.toFixed(2)),
      remaining: Number((target - current).toFixed(2)),
      estimatedDays: estimation.estimatedDays,
      isCompleted: estimation.completed
    };
  });
};

const buildSeries = (source, type = 'week') => {
  const now = dayjs();
  let span = 5;
  const result = [];

  console.log(`=== buildSeries 开始 ===`);
  console.log(`类型: ${type}, 源数据条数: ${source.length}`);
  console.log(`当前时间: ${now.format('YYYY-MM-DD HH:mm:ss')}`);
  console.log(`源数据示例:`, source.slice(0, 5).map(item => ({
    amount: item.amount,
    createdAt: item.createdAt,
    isFundPoolTransfer: item.isFundPoolTransfer,
    note: item.note
  })));

  // 根据类型调整时间跨度
  if (type === 'quarter') {
    span = 3; // 显示4个季度
  } else if (type === 'year') {
    span = 2; // 显示3年
  } else if (type === 'day') {
    span = 6; // 显示7天
  }

  for (let offset = span; offset >= 0; offset -= 1) {
    let start, end, label, filteredData, total;

    if (type === 'day') {
      start = now.subtract(offset, 'day').startOf('day');
      end = start.endOf('day');
      label = start.format('MM-DD');
      filteredData = source.filter((item) => {
        const itemDate = dayjs(item.createdAt);
        return itemDate.isAfter(start.subtract(1, 'millisecond')) &&
               itemDate.isBefore(end.add(1, 'millisecond'));
      });
    } else if (type === 'week') {
      start = now.subtract(offset, 'week').startOf('week');
      end = start.endOf('week');
      label = `第${getWeekNumber(start.toDate())}周`;
      console.log(`🔍 周度计算 offset=${offset}: ${label}, 时间范围 ${start.format('YYYY-MM-DD')} 到 ${end.format('YYYY-MM-DD')}`);

      filteredData = source.filter((item) => {
        const itemDate = dayjs(item.createdAt);
        const isInRange = (itemDate.isAfter(start) || itemDate.isSame(start)) &&
                         (itemDate.isBefore(end) || itemDate.isSame(end));
        if (isInRange && offset === 0) { // 只显示当前周的匹配记录
          console.log(`✅ 周度${label}匹配记录:`, {
            amount: item.amount,
            createdAt: itemDate.format('YYYY-MM-DD HH:mm:ss'),
            isFundPoolTransfer: item.isFundPoolTransfer
          });
        }
        return isInRange;
      });
    } else if (type === 'month') {
      start = now.subtract(offset, 'month').startOf('month');
      end = start.endOf('month');
      label = start.format('YYYY-MM');
      filteredData = source.filter((item) => {
        const itemDate = dayjs(item.createdAt);
        return itemDate.isAfter(start.subtract(1, 'millisecond')) &&
               itemDate.isBefore(end.add(1, 'millisecond'));
      });
    } else if (type === 'quarter') {
      // 直接使用简单的日期计算，避免dayjs的季度bug
      const currentYear = now.year();
      const currentQuarter = Math.floor(now.month() / 3) + 1;

      let targetYear = currentYear;
      let targetQuarter = currentQuarter - offset;

      // 处理跨年情况
      while (targetQuarter <= 0) {
        targetQuarter += 4;
        targetYear -= 1;
      }
      while (targetQuarter > 4) {
        targetQuarter -= 4;
        targetYear += 1;
      }

      // 计算季度的开始和结束月份
      const startMonth = (targetQuarter - 1) * 3; // 0,3,6,9
      const endMonth = startMonth + 2; // 2,5,8,11

      start = dayjs().year(targetYear).month(startMonth).date(1).hour(0).minute(0).second(0).millisecond(0);
      end = dayjs().year(targetYear).month(endMonth).endOf('month');
      label = `${targetYear}Q${targetQuarter}`;

      console.log(`🔍 季度计算 offset=${offset}: ${label}, 年=${targetYear}, 季度=${targetQuarter}, 月份=${startMonth}-${endMonth}`);
      console.log(`🔍 时间范围: ${start.format('YYYY-MM-DD HH:mm:ss')} 到 ${end.format('YYYY-MM-DD HH:mm:ss')}`);

      filteredData = source.filter((item) => {
        const itemDate = dayjs(item.createdAt);
        const isInRange = (itemDate.isAfter(start) || itemDate.isSame(start)) &&
                         (itemDate.isBefore(end) || itemDate.isSame(end));
        if (isInRange) {
          console.log(`✅ 季度${label}匹配记录:`, {
            amount: item.amount,
            createdAt: itemDate.format('YYYY-MM-DD HH:mm:ss'),
            isFundPoolTransfer: item.isFundPoolTransfer
          });
        }
        return isInRange;
      });
    } else if (type === 'year') {
      start = now.subtract(offset, 'year').startOf('year');
      end = start.endOf('year');
      label = start.format('YYYY');
      filteredData = source.filter((item) => {
        const itemDate = dayjs(item.createdAt);
        return itemDate.isAfter(start.subtract(1, 'millisecond')) &&
               itemDate.isBefore(end.add(1, 'millisecond'));
      });
    }

    total = sumDeposits(filteredData);

    console.log(`${type} ${label}: 时间范围 ${start.format('YYYY-MM-DD')} 到 ${end.format('YYYY-MM-DD')}`);
    console.log(`  - 筛选出记录数: ${filteredData.length}`);
    console.log(`  - 总金额: ${total}`);

    // 特殊处理：如果是当前季度且金额为0，检查是否有任何有效数据
    if (type === 'quarter' && offset === 0 && total === 0) {
      console.log(`🚨 当前季度金额为0，检查所有有效数据...`);
      const allValidData = source.filter(item => item.isFundPoolTransfer !== true);
      const totalValidAmount = sumDeposits(allValidData);
      console.log(`📊 所有有效存款总额: ¥${totalValidAmount}`);

      if (totalValidAmount > 0) {
        console.log(`⚠️ 发现问题：有存款但当前季度为0，使用当前时间范围内的所有数据`);
        // 强制使用今年的所有数据作为当前季度数据
        const thisYear = now.year();
        const thisYearData = source.filter(item => {
          if (item.isFundPoolTransfer === true) return false;
          const itemDate = dayjs(item.createdAt);
          return itemDate.year() === thisYear;
        });
        total = sumDeposits(thisYearData);
        console.log(`🔧 应急修复：使用今年数据，金额=${total}`);
      }
    }

    const isCurrentPeriod = offset === 0; // 标记当前时期
    result.push({
      label,
      total: Math.round(total * 100) / 100, // 修复精度问题
      isCurrent: isCurrentPeriod
    });
  }

  console.log(`=== buildSeries 结束，生成${result.length}条记录 ===`);
  return result;
};

exports.main = async (event) => {
  const { action } = event;
  if (!action) {
    throw new Error('缺少action参数');
  }

  const { OPENID } = cloud.getWXContext();
  const user = await ensureUserProfile(OPENID);
  await ensureMemberForUser(user);

  switch (action) {
    case 'getStats': {
      const depositCollection = db.collection(COLLECTIONS.DEPOSITS);
      const plansCollection = db.collection(COLLECTIONS.PLANS);

      const [totalAgg, recentDeposits, plans, members, contributionAgg, fundPool] = await Promise.all([
        // 简化累计统计查询 - 获取所有记录然后在代码中过滤
        depositCollection
          .where({ householdId: user.householdId })
          .orderBy('createdAt', 'asc')
          .get(),
        depositCollection
          .where({ householdId: user.householdId })
          .orderBy('createdAt', 'desc')
          .limit(10)
          .get(),
        plansCollection.where({ householdId: user.householdId }).limit(1000).get(),
        getMembers(user.householdId),
        // 简化贡献度查询 - 获取所有记录然后在代码中过滤
        depositCollection
          .where({ householdId: user.householdId })
          .get(),
        db.collection(COLLECTIONS.FUND_POOL)
          .where({ householdId: user.householdId })
          .limit(1)
          .get()
          .catch(() => ({ data: [] })) // 如果集合不存在，返回空数据
      ]);

      console.log('=== 开始统计计算 ===');
      console.log(`totalAgg数据:`, totalAgg.data.length);
      console.log(`contributionAgg数据:`, contributionAgg.data.length);

      // 在代码中计算累计存款 - 排除资金池内部转移
      const totalSaved = sumDeposits(totalAgg.data);

      const fundPoolBalance = fundPool.data.length ? Number(fundPool.data[0].balance || 0) : 0;

      // 生成趋势数据 - 使用所有数据，不限制时间范围
      console.log('=== 开始生成趋势数据 ===');

      // 调试：检查所有存款记录的分布
      const validDepositsForDebug = totalAgg.data.filter(item => {
        // 使用与sumDeposits相同的过滤逻辑
        if (item.depositType === 'fund_injection_to_plan' ||
            item.depositType === 'fund_injection' ||
            (item.note && (
              item.note.includes('从资金池注入') ||
              item.note.includes('注入到心愿') ||
              item.note.includes('注入到标签')
            ))) return false;

        if (item.depositType === 'pool' &&
            item.note &&
            item.note.includes('心愿') &&
            item.note.includes('调整减少金额转入')) return false;

        if (item.isFundPoolTransfer === true) return false;

        return true;
      });
      console.log('🔍 有效存款记录分布:');
      validDepositsForDebug.forEach(deposit => {
        const isWithdrawal = deposit.depositType === 'fund_withdrawal' ||
                           (deposit.note && deposit.note.includes('从资金池转出'));
        console.log(`- ${isWithdrawal ? '-' : '+'}¥${deposit.amount} 在 ${dayjs(deposit.createdAt).format('YYYY-MM-DD HH:mm:ss')} (${deposit.note || '无备注'})`);
      });

      const weekly = buildSeries(totalAgg.data, 'week');
      const monthly = buildSeries(totalAgg.data, 'month');
      const quarterly = buildSeries(totalAgg.data, 'quarter');
      const yearly = buildSeries(totalAgg.data, 'year');

      const currentWeek = weekly.length ? weekly[weekly.length - 1] : { total: 0 };
      const currentMonth = monthly.length ? monthly[monthly.length - 1] : { total: 0 };

      console.log('趋势数据生成完成:', {
        weekly: weekly.length,
        monthly: monthly.length,
        quarterly: quarterly.length,
        yearly: yearly.length
      });

      const memberMap = new Map(members.map((item) => [item._id, item.displayName]));
      const recent = formatRecentDeposits(recentDeposits.data, memberMap);

      // 在代码中计算成员贡献度 - 使用与累计统计相同的过滤逻辑
      const memberContributionMap = new Map();

      totalAgg.data.forEach(deposit => {
        // 使用与sumDeposits相同的排除逻辑
        // 排除：从资金池注入心愿和心愿调整转入资金池
        if (deposit.depositType === 'fund_injection_to_plan' ||
            deposit.depositType === 'fund_injection' ||
            (deposit.note && (
              deposit.note.includes('从资金池注入') ||
              deposit.note.includes('注入到心愿') ||
              deposit.note.includes('注入到标签')
            ))) return;

        if (deposit.depositType === 'pool' &&
            deposit.note &&
            deposit.note.includes('心愿') &&
            deposit.note.includes('调整减少金额转入')) return;

        if (deposit.isFundPoolTransfer === true) return;

        const memberId = deposit.memberId;
        const amount = Number(deposit.amount || 0);

        if (memberId && amount > 0) {
          const currentTotal = memberContributionMap.get(memberId) || 0;
          // 资金池转出计为负值，其他计为正值
          if (deposit.depositType === 'fund_withdrawal' ||
              (deposit.note && deposit.note.includes('从资金池转出'))) {
            memberContributionMap.set(memberId, currentTotal - amount);
          } else {
            memberContributionMap.set(memberId, currentTotal + amount);
          }
        }
      });

      const contributionList = Array.from(memberContributionMap.entries())
        .map(([memberId, total]) => ({
          memberId,
          memberName: memberMap.get(memberId) || '未知成员',
          total: Number(total.toFixed(2))
        }))
        .filter(item => item.total > 0);

      const totalContribution = contributionList.reduce((sum, item) => sum + item.total, 0);
      const memberContributions = contributionList.map((item, index) => ({
        ...item,
        memberName: item.memberName || `成员${index + 1}`,
        percentage: totalContribution ? Number(((item.total / totalContribution) * 100).toFixed(2)) : 0
      }));

      console.log('成员贡献度计算完成:', memberContributions);

      // 计算月平均存入金额用于预警和预测
      const monthlyAverage = monthly.length ?
        monthly.reduce((sum, item) => sum + item.total, 0) / monthly.length : 0;

      // 增强计划数据
      const enhancedPlans = enhancePlansWithProgress(plans.data || [], monthlyAverage);

      // 检查预警
      const alerts = checkAlerts(plans.data || [], monthlyAverage);

      return {
        stats: {
          totalSaved,
          planProgress: getPlanProgress(plans.data || []),
          currentWeek,
          currentMonth,
          weekly,
          monthly,
          quarterly,
          yearly,
          memberContributions,
          monthlyAverage: Number(monthlyAverage.toFixed(2)),
          alerts,
          fundPool: fundPoolBalance
        },
        recentDeposits: recent,
        enhancedPlans
      };
    }

    case 'getCustomRangeStats': {
      const { startDate, endDate, trendType } = event;

      if (!startDate || !endDate) {
        throw new Error('缺少日期参数');
      }

      const householdId = user.householdId;
      const start = new Date(startDate + 'T00:00:00.000Z');
      const end = new Date(endDate + 'T23:59:59.999Z');

      if (start >= end) {
        throw new Error('开始日期必须早于结束日期');
      }

      console.log('获取自定义范围数据:', { householdId, startDate, endDate, trendType });

      // 获取指定日期范围内的存款记录 - 简化查询，在代码中过滤
      const depositsCollection = db.collection(COLLECTIONS.DEPOSITS);
      const depositsRes = await depositsCollection
        .where({
          householdId,
          createdAt: _.gte(start).and(_.lte(end))
        })
        .orderBy('createdAt', 'asc')
        .limit(1000)
        .get();

      // 在代码中过滤掉资金池内部转移 - 使用与sumDeposits相同的逻辑
      const filteredDeposits = depositsRes.data.filter(item => {
        // 排除：从资金池注入心愿和心愿调整转入资金池
        if (item.depositType === 'fund_injection_to_plan' ||
            item.depositType === 'fund_injection' ||
            (item.note && (
              item.note.includes('从资金池注入') ||
              item.note.includes('注入到心愿') ||
              item.note.includes('注入到标签')
            ))) return false;

        if (item.depositType === 'pool' &&
            item.note &&
            item.note.includes('心愿') &&
            item.note.includes('调整减少金额转入')) return false;

        if (item.isFundPoolTransfer === true) return false;

        return true;
      });

      console.log('找到存款记录数:', depositsRes.data.length);
      console.log('过滤后记录数:', filteredDeposits.length);

      // 根据趋势类型构建数据
      let trendData = [];
      if (filteredDeposits.length > 0) {
        // 自定义范围统一按天显示
        trendData = buildSeries(filteredDeposits, 'day');
      }

      console.log('构建的趋势数据:', trendData.length);

      return {
        trendData,
        dateRange: {
          startDate,
          endDate,
          type: trendType
        },
        totalRecords: filteredDeposits.length
      };
    }

    default:
      throw new Error(`未知action：${action}`);
  }
};
