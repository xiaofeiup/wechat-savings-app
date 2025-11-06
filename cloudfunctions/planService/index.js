const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const db = cloud.database();
const _ = db.command;

const COLLECTIONS = {
  USERS: 'users',
  MEMBERS: 'members',
  PLANS: 'plans',
  DEPOSITS: 'deposits',
  FUND_POOL: 'fund_pool',
  PLAN_CHANGES: 'plan_changes',
  TAGS: 'tags',
  RESET_REQUESTS: 'reset_requests'
};

const ROLE_LABELS = {
  saver: '存钱人',
  withdrawer: '支取人',
  both: '存取一体'
};

const generateCode = () => Math.random().toString(36).slice(2, 8).toUpperCase();

const getServerDate = () => new Date();

const decorateMember = (member) => ({
  ...member,
  roleLabel: ROLE_LABELS[member.role] || '成员'
});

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

  const displayName = `成员${householdId.slice(-4)}`;
  const now = getServerDate();
  const payload = {
    openId,
    displayName,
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

  const now = getServerDate();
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

const getHouseholdMembers = async (householdId) => {
  const collection = db.collection(COLLECTIONS.MEMBERS);
  const { data } = await collection
    .where({ householdId })
    .limit(1000)
    .orderBy('createdAt', 'asc')
    .get();
  return data.map(decorateMember);
};

const getHouseholdPlans = async (householdId) => {
  const collection = db.collection(COLLECTIONS.PLANS);
  const { data } = await collection
    .where({ householdId })
    .limit(1000)
    .orderBy('createdAt', 'asc')
    .get();

  // 在内存中按权重排序，因为weight字段可能不存在索引
  return data.sort((a, b) => Number(b.weight || 0) - Number(a.weight || 0));
};

const normalizePlanOwners = (plans, members) => {
  const memberMap = new Map(members.map((item) => [item._id, item.displayName]));
  const allMemberIds = members.map((member) => member._id);
  return plans.map((plan) => {
    const ownerIds = Array.isArray(plan.ownerIds) && plan.ownerIds.length ? plan.ownerIds : allMemberIds;
    const filteredOwnerIds = [...new Set(ownerIds)].filter((id) => memberMap.has(id)); // 去重并过滤
    const normalizedOwnerIds = filteredOwnerIds.length ? filteredOwnerIds : allMemberIds;
    const ownerNames = normalizedOwnerIds.map((id) => memberMap.get(id));
    return {
      ...plan,
      ownerIds: normalizedOwnerIds,
      ownerNames
    };
  });
};

const removeMemberFromPlans = async (householdId, memberId) => {
  await db
    .collection(COLLECTIONS.PLANS)
    .where({ householdId, ownerIds: memberId })
    .update({ data: { ownerIds: _.pull(memberId) } });

  const members = await getHouseholdMembers(householdId);
  const fallbackOwnerIds = members.map((item) => item._id);
  if (fallbackOwnerIds.length) {
    await db
      .collection(COLLECTIONS.PLANS)
      .where({ householdId, ownerIds: _.size(0) })
      .update({ data: { ownerIds: fallbackOwnerIds } });
  }
};

const clearHouseholdData = async (householdId) => {
  try {
    console.log('开始清除用户数据:', householdId);

    const collections = [
      { name: COLLECTIONS.PLANS, desc: '心愿' },
      { name: COLLECTIONS.DEPOSITS, desc: '存款记录' },
      { name: COLLECTIONS.FUND_POOL, desc: '资金池' },
      { name: COLLECTIONS.PLAN_CHANGES, desc: '心愿变更记录' },
      { name: COLLECTIONS.TAGS, desc: '自定义标签' },
      { name: COLLECTIONS.MEMBERS, desc: '成员' }
    ];

    let totalDeleted = 0;

    for (const collectionInfo of collections) {
      try {
        const collection = db.collection(collectionInfo.name);
        let hasMore = true;

        while (hasMore) {
          const { data } = await collection
            .where({ householdId })
            .limit(20)
            .get();

          if (data.length === 0) {
            hasMore = false;
            break;
          }

          const deletePromises = data.map((item) => collection.doc(item._id).remove());
          await Promise.all(deletePromises);

          totalDeleted += data.length;
          console.log(`已删除 ${collectionInfo.desc} ${data.length} 条记录`);
        }
      } catch (error) {
        if (error.errCode === -502005 || (error.message && error.message.includes('collection not exists'))) {
          console.log(`集合 ${collectionInfo.desc} 不存在，跳过`);
          continue;
        }
        throw error;
      }
    }

    console.log(`✅ 数据清除完成，共删除 ${totalDeleted} 条记录`);

    return {
      success: true,
      message: `已清除 ${totalDeleted} 条记录`,
      deletedCount: totalDeleted
    };

  } catch (error) {
    console.error('❌ 清除数据失败:', error);
    throw new Error(`清除数据失败: ${error.message}`);
  }
};

const getLatestResetRequest = async (householdId) => {
  const collection = db.collection(COLLECTIONS.RESET_REQUESTS);

  try {
    const { data } = await collection
      .where({ householdId })
      .orderBy('createdAt', 'desc')
      .limit(1)
      .get();

    return data.length ? data[0] : null;
  } catch (error) {
    if (error.errCode === -502005 || (error.message && error.message.includes('collection not exists'))) {
      return null;
    }
    throw error;
  }
};

const decorateResetRequest = (request, members) => {
  if (!request) {
    return null;
  }

  const memberMap = new Map(members.map((item) => [item._id, item]));
  const snapshotMap = new Map(
    (request.requiredMembersSnapshot || []).map((item) => [item.memberId, item])
  );
  const approvals = Array.isArray(request.approvals) ? request.approvals : [];
  const approvalMap = new Map(approvals.map((item) => [item.memberId, item]));
  const requiredIds = Array.isArray(request.requiredMemberIds) ? request.requiredMemberIds : [];

  const requiredMembers = requiredIds.map((memberId) => {
    const memberInfo = memberMap.get(memberId) || snapshotMap.get(memberId) || {};
    const approval = approvalMap.get(memberId);
    const safeId = memberId ? String(memberId) : '';
    const suffix = safeId.length > 4 ? safeId.slice(-4) : safeId;
    return {
      memberId,
      memberName: memberInfo.displayName || approval?.memberName || (suffix ? `成员${suffix}` : '成员'),
      approved: !!approval,
      approvedAt: approval?.approvedAt || null
    };
  });

  const pendingMembers = requiredMembers.filter((item) => !item.approved);

  return {
    ...request,
    approvals: approvals.map((item) => ({
      ...item,
      memberName:
        item.memberName ||
        memberMap.get(item.memberId)?.displayName ||
        snapshotMap.get(item.memberId)?.displayName ||
        (() => {
          const safeId = item.memberId ? String(item.memberId) : '';
          const suffix = safeId.length > 4 ? safeId.slice(-4) : safeId;
          return suffix ? `成员${suffix}` : '成员';
        })()
    })),
    requiredMembers,
    pendingMembers
  };
};

const maybeCompleteReset = async (request, members) => {
  if (!request || request.status !== 'pending') {
    return {
      request,
      completed: request ? request.status === 'completed' : false,
      clearResult: request?.clearResult || null
    };
  }

  const collection = db.collection(COLLECTIONS.RESET_REQUESTS);
  const approvalIds = new Set((request.approvals || []).map((item) => item.memberId));
  const requiredIds = Array.isArray(request.requiredMemberIds) ? request.requiredMemberIds : [];
  const memberIdSet = new Set(members.map((item) => item._id));

  const effectiveRequiredIds = requiredIds.filter((id) => memberIdSet.has(id));
  const baseline = effectiveRequiredIds.length ? effectiveRequiredIds : requiredIds;

  const allApproved = baseline.every((id) => approvalIds.has(id));

  if (!allApproved) {
    return { request, completed: false, clearResult: null };
  }

  const clearResult = await clearHouseholdData(request.householdId);
  const now = getServerDate();

  const updatePayload = {
    status: 'completed',
    updatedAt: now,
    completedAt: now,
    resultMessage: clearResult.message,
    deletedCount: clearResult.deletedCount || 0,
    clearResult
  };

  await collection.doc(request._id).update({
    data: updatePayload
  });

  const updatedRequest = {
    ...request,
    ...updatePayload
  };

  return {
    request: updatedRequest,
    completed: true,
    clearResult
  };
};

// 资金池管理函数 - 使用现有的deposits集合计算资金池余额
const getFundPool = async (householdId) => {
  try {
    // 使用deposits集合计算资金池余额
    const depositsCollection = db.collection(COLLECTIONS.DEPOSITS);

    // 获取所有存入资金池的记录
    const poolDeposits = await depositsCollection
      .where({
        householdId: householdId,
        depositType: 'pool'
      })
      .get();

    // 获取所有从资金池支出的记录（注入到心愿的记录）
    const withdrawals = await depositsCollection
      .where({
        householdId: householdId,
        depositType: _.in(['fund_injection', 'fund_withdrawal'])
      })
      .get();

    // 计算总收入
    const totalIncome = poolDeposits.data.reduce((sum, deposit) => {
      return sum + Number(deposit.amount || 0);
    }, 0);

    // 计算总支出
    const totalWithdrawals = withdrawals.data.reduce((sum, withdrawal) => {
      return sum + Number(withdrawal.amount || 0);
    }, 0);

    // 计算当前余额
    const balance = Math.max(0, totalIncome - totalWithdrawals);

    // 计算来源分布（历史总收入）
    const wishAdjustmentsTotal = poolDeposits.data
      .filter(d => d.sourceType === 'wishAdjustments' || (d.note && d.note.includes('心愿') && d.note.includes('调整')))
      .reduce((sum, deposit) => sum + Number(deposit.amount || 0), 0);

    const directDepositsTotal = poolDeposits.data
      .filter(d => d.sourceType === 'directDeposits' || !(d.note && d.note.includes('心愿') && d.note.includes('调整')))
      .reduce((sum, deposit) => sum + Number(deposit.amount || 0), 0);

    // 按比例计算当前余额中各来源的分布
    const totalSources = wishAdjustmentsTotal + directDepositsTotal;
    let wishAdjustments = 0;
    let directDeposits = 0;

    if (totalSources > 0 && balance > 0) {
      // 按原始比例分配当前余额
      wishAdjustments = Number((balance * (wishAdjustmentsTotal / totalSources)).toFixed(2));
      directDeposits = Number((balance - wishAdjustments).toFixed(2));
    }

    return {
      householdId,
      balance: Number(balance.toFixed(2)),
      sources: {
        wishAdjustments: Number(wishAdjustments.toFixed(2)),
        directDeposits: Number(directDeposits.toFixed(2))
      },
      lastUpdated: new Date(),
      lastOperation: '基于存款记录计算'
    };
  } catch (error) {
    console.log('getFundPool 错误:', error);
    // 返回默认值
    return {
      householdId,
      balance: 0,
      sources: {
        wishAdjustments: 0,
        directDeposits: 0
      }
    };
  }
};

// 简化的资金池更新 - 直接操作deposits集合
const updateFundPool = async (householdId, amount, operation = 'add', description = '', sourceType = 'directDeposits') => {
  console.log('updateFundPool 调用:', { householdId, amount, operation, description, sourceType });

  try {
    const depositsCollection = db.collection(COLLECTIONS.DEPOSITS);

    if (operation === 'add') {
      // 添加到资金池 - 记录存款
      const depositData = {
        householdId,
        memberId: '', // 系统操作
        amount,
        note: description || (sourceType === 'wishAdjustments' ? '心愿调整转入' : '直接存入资金池'),
        tag: 'other',
        depositType: 'pool',
        allocations: [],
        sourceType: sourceType, // 记录来源类型
        isFundPoolTransfer: sourceType === 'wishAdjustments', // 心愿调整转入标记为内部转移，不计入累计统计
        createdAt: getServerDate()
      };

      await depositsCollection.add({ data: depositData });
      console.log('✅ 成功记录资金池存入:', depositData);

    } else if (operation === 'subtract') {
      // 从资金池扣除 - 记录支出
      const withdrawalData = {
        householdId,
        memberId: '', // 系统操作
        amount,
        note: description || '从资金池支出',
        tag: 'other',
        depositType: 'fund_injection', // 标记为资金池注入支出
        allocations: [],
        createdAt: getServerDate()
      };

      await depositsCollection.add({ data: withdrawalData });
      console.log('✅ 成功记录资金池支出:', withdrawalData);
    }

    // 重新计算余额
    const fundPool = await getFundPool(householdId);
    return fundPool.balance;

  } catch (error) {
    console.error('❌ 资金池操作失败:', {
      operation,
      amount,
      error: error.message,
      errCode: error.errCode
    });
    throw new Error('资金池操作失败: ' + error.message);
  }
};

const addToFundPool = async (householdId, amount, description, sourceType = 'directDeposits') => {
  return await updateFundPool(householdId, amount, 'add', description, sourceType);
};

const subtractFromFundPool = async (householdId, amount, description) => {
  return await updateFundPool(householdId, amount, 'subtract', description);
};

// 记录心愿变更历史
const recordPlanChange = async (householdId, planId, planName, memberId, changeType, oldAmount, newAmount, description) => {
  try {
    const collection = db.collection(COLLECTIONS.PLAN_CHANGES);
    await collection.add({
      data: {
        householdId,
        planId,
        planName,
        memberId,
        changeType, // 'amount_decrease', 'amount_increase', 'target_change', 'fund_transfer'
        oldAmount: Number(oldAmount || 0),
        newAmount: Number(newAmount || 0),
        amountChanged: Number(newAmount || 0) - Number(oldAmount || 0),
        description,
        createdAt: getServerDate()
      }
    });
  } catch (error) {
    console.error('记录心愿变更失败:', error);
    // 不抛出错误，避免影响主要业务流程
  }
};

// 重新分配权重，确保所有进行中的心愿权重总和为100%
const rebalanceWeights = async (householdId) => {
  const plans = await getHouseholdPlans(householdId);

  // 筛选出进行中的心愿（当前金额小于目标金额）
  const activePlans = plans.filter(plan => {
    const target = Number(plan.targetAmount || 0);
    const current = Number(plan.currentAmount || 0);
    return current < target && target > 0;
  });

  if (activePlans.length === 0) {
    return; // 没有进行中的心愿，无需重新分配
  }

  // 计算当前总权重
  const totalCurrentWeight = activePlans.reduce((sum, plan) => sum + Number(plan.weight || 0), 0);

  if (totalCurrentWeight === 0) {
    // 如果所有心愿权重都是0，平均分配权重
    const avgWeight = Number((100 / activePlans.length).toFixed(2));
    for (const plan of activePlans) {
      await db.collection(COLLECTIONS.PLANS).doc(plan._id).update({
        data: {
          weight: avgWeight,
          updatedAt: getServerDate()
        }
      });
    }
  } else if (totalCurrentWeight !== 100) {
    // 按比例重新分配权重，确保总和为100%
    for (const plan of activePlans) {
      const currentWeight = Number(plan.weight || 0);
      const newWeight = Number(((currentWeight / totalCurrentWeight) * 100).toFixed(2));

      await db.collection(COLLECTIONS.PLANS).doc(plan._id).update({
        data: {
          weight: newWeight,
          updatedAt: getServerDate()
        }
      });
    }
  }
};

exports.main = async (event) => {
  const { action } = event;
  const { OPENID } = cloud.getWXContext();

  if (!action) {
    throw new Error('缺少action参数');
  }

  const user = await ensureUserProfile(OPENID);
  const member = await ensureMemberForUser(user);

  switch (action) {
    case 'initSession': {
      const members = await getHouseholdMembers(user.householdId);
      return {
        householdId: user.householdId,
        profile: {
          _id: user._id,
          displayName: user.displayName,
          memberId: member._id
        },
        members
      };
    }

    case 'fetchPlans': {
      const [members, rawPlans] = await Promise.all([
        getHouseholdMembers(user.householdId),
        getHouseholdPlans(user.householdId)
      ]);

      const plans = normalizePlanOwners(rawPlans, members).map((plan) => ({
        ...plan,
        targetAmount: Number(plan.targetAmount || 0),
        currentAmount: Number(plan.currentAmount || 0)
      }));

      return {
        members,
        plans,
        currentMember: member
      };
    }

    case 'upsertPlan': {
      const planInput = event.plan || {};
      const collection = db.collection(COLLECTIONS.PLANS);
      const ownerIds = Array.isArray(planInput.ownerIds) && planInput.ownerIds.length
        ? planInput.ownerIds
        : [member._id];

      const data = {
        name: planInput.name,
        targetAmount: Number(planInput.targetAmount || 0),
        currentAmount: Number(planInput.currentAmount || 0),
        ownerIds,
        note: planInput.note || '',
        deadline: planInput.deadline || '',
        period: planInput.period || 'monthly',
        periodicAmount: Number(planInput.periodicAmount || 0),
        currency: planInput.currency || 'CNY',
        tag: planInput.tag || 'other',
        weight: Number(planInput.weight || 0),
        householdId: user.householdId,
        updatedAt: getServerDate()
      };

      if (!planInput._id) {
        data.createdAt = getServerDate();
        await collection.add({ data });
      } else {
        const existingPlan = await collection.doc(planInput._id).get().catch(() => null);
        if (!existingPlan || !existingPlan.data || existingPlan.data.householdId !== user.householdId) {
          throw new Error('心愿不存在或无权修改');
        }

        // 检查是否需要将减少的金额转入资金池
        const oldCurrentAmount = Number(existingPlan.data.currentAmount || 0);
        const newCurrentAmount = Number(data.currentAmount || 0);
        const oldTargetAmount = Number(existingPlan.data.targetAmount || 0);
        const newTargetAmount = Number(data.targetAmount || 0);

        console.log('心愿更新检查 - 开始:', {
          planName: data.name,
          oldCurrentAmount,
          newCurrentAmount,
          oldTargetAmount,
          newTargetAmount
        });

        // 计算实际减少的金额
        let amountToFundPool = 0;

        // 如果当前已存金额减少，将减少的金额转入资金池
        if (newCurrentAmount < oldCurrentAmount) {
          const decreaseAmount = oldCurrentAmount - newCurrentAmount;
          amountToFundPool += decreaseAmount;

          console.log('检测到当前金额减少:', {
            decreaseAmount,
            oldCurrentAmount,
            newCurrentAmount
          });

          // 记录心愿变更
          await recordPlanChange(
            user.householdId,
            planInput._id,
            data.name,
            member._id,
            'amount_decrease',
            oldCurrentAmount,
            newCurrentAmount,
            `已存金额从¥${oldCurrentAmount}减少到¥${newCurrentAmount}，差额¥${decreaseAmount}转入资金池`
          );
        }

        // 如果目标金额减少，且当前金额超过新目标，超出部分转入资金池
        if (newTargetAmount < oldTargetAmount && newCurrentAmount > newTargetAmount) {
          const excessAmount = newCurrentAmount - newTargetAmount;
          amountToFundPool += excessAmount;
          // 调整当前金额为新目标金额
          data.currentAmount = newTargetAmount;

          console.log('检测到目标减少导致超出:', {
            excessAmount,
            oldTargetAmount,
            newTargetAmount,
            adjustedCurrentAmount: newTargetAmount
          });

          // 记录心愿变更
          await recordPlanChange(
            user.householdId,
            planInput._id,
            data.name,
            member._id,
            'target_change',
            oldTargetAmount,
            newTargetAmount,
            `目标金额从¥${oldTargetAmount}减少到¥${newTargetAmount}，超出部分¥${excessAmount}转入资金池`
          );
        }

        await collection.doc(planInput._id).update({ data });

        // 如果有金额需要转入资金池，执行转入操作
        if (amountToFundPool > 0) {
          console.log('准备转入资金池:', {
            amountToFundPool,
            householdId: user.householdId,
            planName: data.name
          });

          try {
            const newBalance = await addToFundPool(
              user.householdId,
              amountToFundPool,
              `心愿【${data.name}】调整减少金额转入`,
              'wishAdjustments'  // 指定为心愿调整来源
            );
            console.log('✅ 成功转入资金池:', {
              transferAmount: amountToFundPool,
              newBalance,
              description: `心愿【${data.name}】调整减少金额转入`
            });
          } catch (error) {
            console.error('❌ 转入资金池失败:', {
              error: error.message,
              amount: amountToFundPool,
              householdId: user.householdId
            });
            // 即使资金池操作失败，心愿更新也应该成功
            // 这里可以记录日志或者重试，但不抛出错误
          }
        } else {
          console.log('无需转入资金池 - 没有金额减少');
        }
      }

      // 重新分配权重
      await rebalanceWeights(user.householdId);

      return { success: true };
    }

    case 'deletePlan': {
      const { planId } = event;
      if (!planId) {
        throw new Error('缺少planId');
      }
      const planDoc = await db.collection(COLLECTIONS.PLANS).doc(planId).get().catch(() => null);
      if (!planDoc || !planDoc.data || planDoc.data.householdId !== user.householdId) {
        throw new Error('心愿不存在或无权删除');
      }
      await db.collection(COLLECTIONS.PLANS).doc(planId).remove();

      // 重新分配权重
      await rebalanceWeights(user.householdId);

      return { success: true };
    }

    case 'allocateDeposit': {
      const amount = Number(event.amount || 0);
      if (!amount || amount <= 0) {
        throw new Error('金额必须大于0');
      }

      const memberId = event.memberId || member._id;
      const note = event.note || '';

      const plans = await getHouseholdPlans(user.householdId);
      if (!plans.length) {
        throw new Error('暂无心愿可分配');
      }

      // 过滤出未完成且当前用户有负责权的心愿
      const uncompletedPlans = plans.filter(plan => {
        const target = Number(plan.targetAmount || 0);
        const current = Number(plan.currentAmount || 0);
        const isUncompleted = current < target;

        // 检查当前用户是否是心愿的负责人
        const ownerIds = Array.isArray(plan.ownerIds) ? plan.ownerIds : [];
        const isOwner = ownerIds.includes(member._id);

        return isUncompleted && isOwner;
      });

      if (!uncompletedPlans.length) {
        throw new Error('没有可分配的心愿（已完成或您不是负责人）');
      }

      let remaining = amount;
      const allocations = [];

      // 计算总权重
      const totalWeight = uncompletedPlans.reduce((sum, plan) =>
        sum + Number(plan.weight || 0), 0);

      if (totalWeight > 0) {
        // 按权重分配
        for (let i = 0; i < uncompletedPlans.length; i++) {
          const plan = uncompletedPlans[i];
          const target = Number(plan.targetAmount || 0);
          const current = Number(plan.currentAmount || 0);
          const gap = Math.max(0, Number((target - current).toFixed(2)));
          const weight = Number(plan.weight || 0);

          if (gap <= 0 || weight <= 0) {
            continue;
          }

          // 按权重分配，确保不超过心愿所需金额
          const allocateAmount = Math.min(amount * (weight / totalWeight), gap);

          if (allocateAmount <= 0) {
            continue;
          }

          const finalAmount = Number(allocateAmount.toFixed(2));
          const newCurrent = Number((current + finalAmount).toFixed(2));

          await db.collection(COLLECTIONS.PLANS).doc(plan._id).update({
            data: { currentAmount: newCurrent, updatedAt: getServerDate() }
          });

          allocations.push({
            planId: plan._id,
            planName: plan.name,
            amount: finalAmount
          });

          remaining = Number((remaining - finalAmount).toFixed(2));
          if (remaining <= 0) {
            break;
          }
        }
      } else {
        // 如果没有设置权重，按优先级平均分配
        for (const plan of uncompletedPlans) {
          const target = Number(plan.targetAmount || 0);
          const current = Number(plan.currentAmount || 0);
          const gap = Math.max(0, Number((target - current).toFixed(2)));

          if (gap <= 0) {
            continue;
          }

          const allocateAmount = Math.min(remaining, gap);
          if (allocateAmount <= 0) {
            break;
          }

          const newCurrent = Number((current + allocateAmount).toFixed(2));
          await db.collection(COLLECTIONS.PLANS).doc(plan._id).update({
            data: { currentAmount: newCurrent, updatedAt: getServerDate() }
          });

          allocations.push({
            planId: plan._id,
            planName: plan.name,
            amount: Number(allocateAmount.toFixed(2))
          });

          remaining = Number((remaining - allocateAmount).toFixed(2));
          if (remaining <= 0) {
            break;
          }
        }
      }

      await db.collection(COLLECTIONS.DEPOSITS).add({
        data: {
          householdId: user.householdId,
          memberId,
          amount,
          note,
          tag: event.tag || 'other',
          depositType: 'plan',
          allocations,
          createdAt: getServerDate()
        }
      });

      // 检查是否有心愿完成，重新分配权重
      await rebalanceWeights(user.householdId);

      return {
        totalAmount: amount,
        unallocated: Math.max(0, Number(remaining.toFixed(2))),
        allocations
      };
    }

    case 'updateDeposit': {
      const { depositId } = event;
      const amount = Number(event.amount || 0);
      const note = (event.note || '').trim();

      if (!depositId) {
        throw new Error('缺少depositId');
      }
      if (!amount || amount <= 0) {
        throw new Error('金额必须大于0');
      }

      const depositCollection = db.collection(COLLECTIONS.DEPOSITS);
      const depositDoc = await depositCollection.doc(depositId).get().catch(() => null);
      if (!depositDoc || !depositDoc.data || depositDoc.data.householdId !== user.householdId) {
        throw new Error('存款记录不存在或无权修改');
      }

      const deposit = depositDoc.data;
      const plans = await getHouseholdPlans(user.householdId);
      const planMap = new Map(plans.map((plan) => [plan._id, plan]));

      const revertAllocations = Array.isArray(deposit.allocations) ? deposit.allocations : [];
      for (const allocation of revertAllocations) {
        const plan = planMap.get(allocation.planId);
        if (!plan) {
          continue;
        }
        const current = Number(plan.currentAmount || 0);
        const deduction = Number(allocation.amount || 0);
        const newCurrent = Math.max(0, Number((current - deduction).toFixed(2)));
        if (newCurrent !== current) {
          plan.currentAmount = newCurrent;
          await db.collection(COLLECTIONS.PLANS).doc(plan._id).update({
            data: { currentAmount: newCurrent, updatedAt: getServerDate() }
          });
        }
      }

      let remaining = amount;
      const allocations = [];
      for (const plan of plans) {
        const target = Number(plan.targetAmount || 0);
        const current = Number(plan.currentAmount || 0);
        const gap = Math.max(0, Number((target - current).toFixed(2)));
        if (gap <= 0 || remaining <= 0) {
          continue;
        }

        const allocateAmount = Math.min(remaining, gap);
        if (allocateAmount <= 0) {
          continue;
        }

        const newCurrent = Number((current + allocateAmount).toFixed(2));
        plan.currentAmount = newCurrent;
        await db.collection(COLLECTIONS.PLANS).doc(plan._id).update({
          data: { currentAmount: newCurrent, updatedAt: getServerDate() }
        });

        allocations.push({
          planId: plan._id,
          planName: plan.name,
          amount: Number(allocateAmount.toFixed(2))
        });

        remaining = Number((remaining - allocateAmount).toFixed(2));
        if (remaining <= 0) {
          break;
        }
      }

      await depositCollection.doc(depositId).update({
        data: {
          amount,
          note,
          allocations,
          updatedAt: getServerDate()
        }
      });

      return {
        totalAmount: amount,
        unallocated: Math.max(0, Number(remaining.toFixed(2))),
        allocations
      };
    }

    case 'fetchMembers': {
      const members = await getHouseholdMembers(user.householdId);
      return {
        householdId: user.householdId,
        members,
        profile: {
          _id: user._id,
          displayName: user.displayName,
          memberId: member._id
        }
      };
    }

    case 'addMember': {
      const displayName = (event.displayName || '').trim();
      if (!displayName) {
        throw new Error('成员名称不能为空');
      }

      const role = event.role && ROLE_LABELS[event.role] ? event.role : 'saver';
      const data = {
        householdId: user.householdId,
        displayName,
        role,
        createdAt: getServerDate(),
        updatedAt: getServerDate()
      };
      await db.collection(COLLECTIONS.MEMBERS).add({ data });
      return { success: true };
    }

    case 'removeMember': {
      const { memberId } = event;
      if (!memberId) {
        throw new Error('缺少memberId');
      }

      const target = await db.collection(COLLECTIONS.MEMBERS).doc(memberId).get();
      if (!target.data || target.data.householdId !== user.householdId) {
        throw new Error('成员不存在');
      }

      if (target.data.userOpenId && target.data.userOpenId === user.openId) {
        throw new Error('不能移除自己');
      }

      await db.collection(COLLECTIONS.MEMBERS).doc(memberId).remove();
      await removeMemberFromPlans(user.householdId, memberId);
      return { success: true };
    }

    case 'updateProfile': {
      const displayName = (event.displayName || '').trim();
      if (!displayName) {
        throw new Error('昵称不能为空');
      }

      const now = getServerDate();
      await db.collection(COLLECTIONS.USERS).doc(user._id).update({
        data: { displayName, updatedAt: now }
      });

      await db
        .collection(COLLECTIONS.MEMBERS)
        .where({ householdId: user.householdId, userOpenId: user.openId })
        .update({ data: { displayName, updatedAt: now } });

      return { success: true };
    }

    case 'joinHousehold': {
      const targetHouseholdId = (event.householdId || '').trim();
      if (!targetHouseholdId) {
        throw new Error('请输入团队代码');
      }

      const memberCollection = db.collection(COLLECTIONS.MEMBERS);
      const existing = await memberCollection.where({ householdId: targetHouseholdId }).limit(1).get();
      if (!existing.data.length) {
        throw new Error('团队不存在');
      }

      if (targetHouseholdId === user.householdId) {
        return { success: true };
      }

      await memberCollection
        .where({ householdId: user.householdId, userOpenId: user.openId })
        .remove();

      const now = getServerDate();
      await db.collection(COLLECTIONS.USERS).doc(user._id).update({
        data: { householdId: targetHouseholdId, updatedAt: now }
      });

      user.householdId = targetHouseholdId;
      await ensureMemberForUser(user);

      return { success: true };
    }

    case 'transferFunds': {
      const { fromPlanId, toPlanId, amount } = event;
      const transferAmount = Number(amount || 0);

      if (!fromPlanId || !transferAmount || transferAmount <= 0) {
        throw new Error('参数错误');
      }

      // 获取源心愿
      const fromPlan = await db.collection(COLLECTIONS.PLANS).doc(fromPlanId).get();
      if (!fromPlan.data || fromPlan.data.householdId !== user.householdId) {
        throw new Error('源心愿不存在');
      }

      const fromCurrent = Number(fromPlan.data.currentAmount || 0);
      if (fromCurrent < transferAmount) {
        throw new Error('转移金额超过心愿已有资金');
      }

      // 更新源心愿
      const newFromAmount = Number((fromCurrent - transferAmount).toFixed(2));
      await db.collection(COLLECTIONS.PLANS).doc(fromPlanId).update({
        data: { currentAmount: newFromAmount, updatedAt: getServerDate() }
      });

      if (toPlanId) {
        // 转移到指定心愿
        const toPlan = await db.collection(COLLECTIONS.PLANS).doc(toPlanId).get();
        if (!toPlan.data || toPlan.data.householdId !== user.householdId) {
          throw new Error('目标心愿不存在');
        }

        const toCurrent = Number(toPlan.data.currentAmount || 0);
        const newToAmount = Number((toCurrent + transferAmount).toFixed(2));
        await db.collection(COLLECTIONS.PLANS).doc(toPlanId).update({
          data: { currentAmount: newToAmount, updatedAt: getServerDate() }
        });
      }
      // 如果没有toPlanId，则转移到资金池（暂时不实现资金池表）

      return { success: true };
    }

    case 'allocateByTag': {
      const amount = Number(event.amount || 0);
      if (!amount || amount <= 0) {
        throw new Error('金额必须大于0');
      }

      const memberId = event.memberId || member._id;
      const note = event.note || '';
      const tag = event.tag || 'other';

      const plans = await getHouseholdPlans(user.householdId);

      // 筛选出匹配标签的心愿
      const taggedPlans = plans.filter(plan => plan.tag === tag);

      if (taggedPlans.length === 0) {
        throw new Error(`没有找到标签为"${tag}"的心愿`);
      }

      // 计算未完成且当前用户有负责权的心愿
      const uncompletedPlans = taggedPlans.filter(plan => {
        const target = Number(plan.targetAmount || 0);
        const current = Number(plan.currentAmount || 0);
        const isUncompleted = current < target;

        // 检查当前用户是否是心愿的负责人
        const ownerIds = Array.isArray(plan.ownerIds) ? plan.ownerIds : [];
        const isOwner = ownerIds.includes(member._id);

        return isUncompleted && isOwner;
      });

      if (uncompletedPlans.length === 0) {
        throw new Error('该标签下没有可分配的心愿（已完成或您不是负责人）');
      }

      let remaining = amount;
      const allocations = [];

      // 按权重分配资金到同标签的心愿
      const totalWeight = uncompletedPlans.reduce((sum, plan) => sum + Number(plan.weight || 0), 0);

      if (totalWeight > 0) {
        // 按权重分配
        for (const plan of uncompletedPlans) {
          if (remaining <= 0) break;

          const weight = Number(plan.weight || 0);
          if (weight <= 0) continue;

          const target = Number(plan.targetAmount || 0);
          const current = Number(plan.currentAmount || 0);
          const gap = Math.max(0, Number((target - current).toFixed(2)));

          if (gap <= 0) continue;

          const weightRatio = weight / totalWeight;
          const proposedAmount = Number((amount * weightRatio).toFixed(2));
          const finalAmount = Math.min(remaining, gap, proposedAmount);

          if (finalAmount <= 0) continue;

          const newCurrent = Number((current + finalAmount).toFixed(2));
          await db.collection(COLLECTIONS.PLANS).doc(plan._id).update({
            data: { currentAmount: newCurrent, updatedAt: getServerDate() }
          });

          allocations.push({
            planId: plan._id,
            planName: plan.name,
            amount: finalAmount
          });

          remaining = Number((remaining - finalAmount).toFixed(2));
        }
      } else {
        // 如果没有设置权重，平均分配
        for (const plan of uncompletedPlans) {
          if (remaining <= 0) break;

          const target = Number(plan.targetAmount || 0);
          const current = Number(plan.currentAmount || 0);
          const gap = Math.max(0, Number((target - current).toFixed(2)));

          if (gap <= 0) continue;

          const allocateAmount = Math.min(remaining, gap);
          if (allocateAmount <= 0) continue;

          const newCurrent = Number((current + allocateAmount).toFixed(2));
          await db.collection(COLLECTIONS.PLANS).doc(plan._id).update({
            data: { currentAmount: newCurrent, updatedAt: getServerDate() }
          });

          allocations.push({
            planId: plan._id,
            planName: plan.name,
            amount: Number(allocateAmount.toFixed(2))
          });

          remaining = Number((remaining - allocateAmount).toFixed(2));
        }
      }

      // 记录存款
      await db.collection(COLLECTIONS.DEPOSITS).add({
        data: {
          householdId: user.householdId,
          memberId,
          amount,
          note,
          tag,
          depositType: 'tag',
          allocations,
          createdAt: getServerDate()
        }
      });

      // 检查是否有心愿完成，重新分配权重
      await rebalanceWeights(user.householdId);

      return {
        totalAmount: amount,
        unallocated: remaining,
        allocations
      };
    }

    case 'depositToPool': {
      const amount = Number(event.amount || 0);
      if (!amount || amount <= 0) {
        throw new Error('金额必须大于0');
      }

      const memberId = event.memberId || member._id;
      const note = event.note || '';
      const tag = event.tag || 'other';

      console.log('直接存入资金池:', {
        amount,
        householdId: user.householdId,
        note
      });

      try {
        // 直接记录存款历史
        await db.collection(COLLECTIONS.DEPOSITS).add({
          data: {
            householdId: user.householdId,
            memberId,
            amount,
            note,
            tag,
            depositType: 'pool',
            allocations: [],
            sourceType: 'directDeposits', // 记录来源类型
            isFundPoolTransfer: false, // 标记为直接存入，计入统计
            createdAt: getServerDate()
          }
        });

        // 获取资金池余额用于返回
        const fundPool = await getFundPool(user.householdId);

        console.log('✅ 成功存入资金池:', {
          amount,
          balance: fundPool.balance,
          note
        });

        return {
          totalAmount: amount,
          unallocated: 0,
          allocations: [],
          toPool: true,
          newBalance: fundPool.balance
        };
      } catch (error) {
        console.error('❌ 存入资金池失败:', {
          error: error.message,
          amount,
          householdId: user.householdId
        });
        throw new Error('存入资金池失败: ' + error.message);
      }
    }

    case 'deleteDeposit': {
      const { depositId } = event;
      if (!depositId) {
        throw new Error('缺少depositId');
      }

      const depositCollection = db.collection(COLLECTIONS.DEPOSITS);
      const depositDoc = await depositCollection.doc(depositId).get().catch(() => null);
      if (!depositDoc || !depositDoc.data || depositDoc.data.householdId !== user.householdId) {
        throw new Error('存款记录不存在或无权删除');
      }

      const deposit = depositDoc.data;
      const plans = await getHouseholdPlans(user.householdId);
      const planMap = new Map(plans.map((plan) => [plan._id, plan]));

      // 撤销分配的金额
      const revertAllocations = Array.isArray(deposit.allocations) ? deposit.allocations : [];
      for (const allocation of revertAllocations) {
        const plan = planMap.get(allocation.planId);
        if (!plan) {
          continue;
        }
        const current = Number(plan.currentAmount || 0);
        const deduction = Number(allocation.amount || 0);
        const newCurrent = Math.max(0, Number((current - deduction).toFixed(2)));
        if (newCurrent !== current) {
          await db.collection(COLLECTIONS.PLANS).doc(plan._id).update({
            data: { currentAmount: newCurrent, updatedAt: getServerDate() }
          });
        }
      }

      // 删除存款记录
      await depositCollection.doc(depositId).remove();

      return { success: true };
    }

    case 'injectFromFundPool': {
      const { amount, type, planId, tag } = event;

      if (!amount || amount <= 0) {
        throw new Error('注入金额必须大于0');
      }

      const fundPool = await getFundPool(user.householdId);
      const currentBalance = fundPool.balance || 0;
      if (amount > currentBalance) {
        throw new Error('资金池余额不足');
      }

      const plans = await getHouseholdPlans(user.householdId);
      let targetPlans = [];

      if (type === 'plan') {
        if (!planId) {
          throw new Error('缺少planId');
        }
        const targetPlan = plans.find(p => p._id === planId);
        if (!targetPlan) {
          throw new Error('指定心愿不存在');
        }
        targetPlans = [targetPlan];
      } else if (type === 'tag') {
        if (!tag) {
          throw new Error('缺少tag');
        }
        targetPlans = plans.filter(p => p.tag === tag);
        if (targetPlans.length === 0) {
          throw new Error('该标签下没有心愿');
        }
      } else {
        throw new Error('不支持的注入类型');
      }

      // 按权重分配注入金额，只注入到当前用户负责的心愿
      const activeTargetPlans = targetPlans.filter(plan => {
        const target = Number(plan.targetAmount || 0);
        const current = Number(plan.currentAmount || 0);
        const isUncompleted = current < target && target > 0;

        // 检查当前用户是否是心愿的负责人
        const ownerIds = Array.isArray(plan.ownerIds) ? plan.ownerIds : [];
        const isOwner = ownerIds.includes(member._id);

        return isUncompleted && isOwner;
      });

      if (activeTargetPlans.length === 0) {
        throw new Error('没有可注入的心愿（已完成或您不是负责人）');
      }

      const totalWeight = activeTargetPlans.reduce((sum, plan) => sum + Number(plan.weight || 0), 0);

      if (totalWeight === 0) {
        throw new Error('目标心愿权重总和为0，无法按权重分配');
      }

      const planCollection = db.collection(COLLECTIONS.PLANS);
      const allocations = [];

      for (const plan of activeTargetPlans) {
        const planWeight = Number(plan.weight || 0);
        const allocationAmount = Math.round((amount * planWeight / totalWeight) * 100) / 100;

        if (allocationAmount > 0) {
          const newCurrentAmount = Number(plan.currentAmount || 0) + allocationAmount;
          const targetAmount = Number(plan.targetAmount || 0);
          const finalAmount = Math.min(newCurrentAmount, targetAmount);

          await planCollection.doc(plan._id).update({
            data: { currentAmount: finalAmount }
          });

          allocations.push({
            planId: plan._id,
            planName: plan.name,
            amount: allocationAmount
          });
        }
      }

      // 从资金池扣除注入金额
      await subtractFromFundPool(
        user.householdId,
        amount,
        `注入到${type === 'plan' ? '心愿' : '标签'}：${type === 'plan' ? targetPlans[0].name : tag}`
      );

      // 记录资金注入到心愿的存款记录，标记为资金池转移，不计入累计统计
      await db.collection(COLLECTIONS.DEPOSITS).add({
        data: {
          householdId: user.householdId,
          memberId: '', // 系统操作
          amount,
          note: `从资金池注入到${type === 'plan' ? '心愿' : '标签'}：${type === 'plan' ? targetPlans[0].name : tag}`,
          tag: type === 'tag' ? tag : 'other',
          depositType: 'fund_injection_to_plan', // 新的存款类型，标识从资金池注入到心愿
          allocations,
          isFundPoolTransfer: true, // 标记为资金池内部转移，不计入累计统计
          createdAt: getServerDate()
        }
      });

      return {
        success: true,
        allocations,
        totalAmount: amount
      };
    }

    case 'withdrawFromFundPool': {
      const { amount, note } = event;
      const numericAmount = Number(amount);

      if (!numericAmount || numericAmount <= 0) {
        throw new Error('转出金额必须大于0');
      }

      const fundPool = await getFundPool(user.householdId);
      if (numericAmount > Number(fundPool.balance || 0)) {
        throw new Error('资金池余额不足');
      }

      await db.collection(COLLECTIONS.DEPOSITS).add({
        data: {
          householdId: user.householdId,
          memberId: member ? member._id : '',
          amount: numericAmount,
          note: note ? `资金池转出：${note}` : '资金池转出',
          tag: 'other',
          depositType: 'fund_withdrawal',
          allocations: [],
          isFundPoolTransfer: false,
          createdAt: getServerDate()
        }
      });

      const updatedFundPool = await getFundPool(user.householdId);

      return {
        success: true,
        balance: updatedFundPool.balance
      };
    }

    case 'fetchPlanChanges': {
      try {
        const collection = db.collection(COLLECTIONS.PLAN_CHANGES);
        const { data } = await collection
          .where({ householdId: user.householdId })
          .orderBy('createdAt', 'desc')
          .limit(10)
          .get();

        return {
          planChanges: data.map(change => ({
            _id: change._id,
            planName: change.planName,
            changeType: change.changeType,
            oldAmount: Number(change.oldAmount || 0),
            newAmount: Number(change.newAmount || 0),
            amountChanged: Number(change.amountChanged || 0),
            description: change.description,
            createdAt: change.createdAt
          }))
        };
      } catch (error) {
        // 如果集合不存在，返回空数组
        if (error.errCode === -502005 || error.message.includes('collection not exists')) {
          return { planChanges: [] };
        }
        throw error;
      }
    }

    case 'getFundPoolDetails': {
      const fundPool = await getFundPool(user.householdId);
      return {
        fundPool: {
          balance: fundPool.balance || 0,
          sources: {
            wishAdjustments: fundPool.sources?.wishAdjustments || 0,
            directDeposits: fundPool.sources?.directDeposits || 0
          },
          lastUpdated: fundPool.lastUpdated,
          lastOperation: fundPool.lastOperation
        }
      };
    }

    case 'createTag': {
      const { tag } = event;
      if (!tag || !tag.label || !tag.value) {
        throw new Error('标签信息不完整');
      }

      const collection = db.collection(COLLECTIONS.TAGS);

      // 检查标签是否已存在（处理集合不存在的情况）
      let existing = { data: [] };
      try {
        existing = await collection
          .where({
            householdId: user.householdId,
            $or: [
              { value: tag.value },
              { label: tag.label }
            ]
          })
          .limit(1)
          .get();
      } catch (error) {
        // 如果集合不存在，忽略错误，继续创建
        if (error.errCode !== -502005 && !error.message.includes('collection not exists')) {
          throw error;
        }
      }

      if (existing.data.length > 0) {
        throw new Error('标签名称或代码已存在');
      }

      const now = getServerDate();
      await collection.add({
        data: {
          householdId: user.householdId,
          label: tag.label,
          value: tag.value,
          createdAt: now,
          updatedAt: now
        }
      });

      return { success: true };
    }

    case 'updateTag': {
      const { tag } = event;
      if (!tag || !tag.label || !tag.value || !tag.originalValue) {
        throw new Error('标签信息不完整');
      }

      const collection = db.collection(COLLECTIONS.TAGS);

      // 如果标签代码发生了变化，需要检查新代码是否已被使用
      if (tag.value !== tag.originalValue) {
        let existing = { data: [] };
        try {
          existing = await collection
            .where({
              householdId: user.householdId,
              value: tag.value
            })
            .limit(1)
            .get();
        } catch (error) {
          if (error.errCode !== -502005 && !error.message.includes('collection not exists')) {
            throw error;
          }
        }

        if (existing.data.length > 0) {
          throw new Error('新的标签代码已被使用');
        }

        // 更新所有使用旧标签的心愿
        await db.collection(COLLECTIONS.PLANS)
          .where({
            householdId: user.householdId,
            tag: tag.originalValue
          })
          .update({
            data: {
              tag: tag.value,
              updatedAt: getServerDate()
            }
          });
      }

      // 更新标签信息
      try {
        await collection
          .where({
            householdId: user.householdId,
            value: tag.originalValue
          })
          .update({
            data: {
              label: tag.label,
              value: tag.value,
              updatedAt: getServerDate()
            }
          });
      } catch (error) {
        if (error.errCode !== -502005 && !error.message.includes('collection not exists')) {
          throw error;
        }
        // 如果集合不存在，说明是默认标签，无需更新数据库
      }

      return { success: true };
    }

    case 'deleteTag': {
      const { tagValue } = event;
      if (!tagValue) {
        throw new Error('缺少标签代码');
      }

      // 检查是否有心愿使用此标签
      const plansWithTag = await db.collection(COLLECTIONS.PLANS)
        .where({
          householdId: user.householdId,
          tag: tagValue
        })
        .count();

      if (plansWithTag.total > 0) {
        throw new Error('该标签下还有心愿，无法删除');
      }

      // 删除标签
      try {
        await db.collection(COLLECTIONS.TAGS)
          .where({
            householdId: user.householdId,
            value: tagValue
          })
          .remove();
      } catch (error) {
        if (error.errCode !== -502005 && !error.message.includes('collection not exists')) {
          throw error;
        }
        // 如果集合不存在，说明是默认标签，不能删除
        throw new Error('默认标签无法删除');
      }

      return { success: true };
    }

    case 'fetchTags': {
      try {
        const collection = db.collection(COLLECTIONS.TAGS);
        const { data } = await collection
          .where({ householdId: user.householdId })
          .orderBy('createdAt', 'asc')
          .get();

        return { tags: data };
      } catch (error) {
        // 如果集合不存在，返回空数组
        if (error.errCode === -502005 || error.message.includes('collection not exists')) {
          return { tags: [] };
        }
        throw error;
      }
    }

    case 'initDefaultTags': {
      const collection = db.collection(COLLECTIONS.TAGS);
      const defaultTags = [
        { value: 'housing', label: '住房' },
        { value: 'electronics', label: '电子设备' },
        { value: 'travel', label: '出行' },
        { value: 'food', label: '餐饮' },
        { value: 'other', label: '其他' }
      ];

      try {
        // 检查是否已有标签
        const existing = await collection
          .where({ householdId: user.householdId })
          .limit(1)
          .get();

        if (existing.data.length > 0) {
          return { message: '标签已存在，无需初始化' };
        }
      } catch (error) {
        // 集合不存在，继续创建
      }

      const now = getServerDate();
      const promises = defaultTags.map(tag =>
        collection.add({
          data: {
            householdId: user.householdId,
            label: tag.label,
            value: tag.value,
            isDefault: true,
            createdAt: now,
            updatedAt: now
          }
        })
      );

      await Promise.all(promises);
      return { message: '默认标签初始化完成' };
    }

    case 'getResetStatus': {
      const members = await getHouseholdMembers(user.householdId);
      const request = await getLatestResetRequest(user.householdId);

      return {
        request: decorateResetRequest(request, members),
        members
      };
    }

    case 'requestReset': {
      const members = await getHouseholdMembers(user.householdId);
      if (!members.length) {
        throw new Error('暂无团队成员，无法发起重置');
      }

      const collection = db.collection(COLLECTIONS.RESET_REQUESTS);
      const now = getServerDate();
      const memberId = member._id;

      let request = await getLatestResetRequest(user.householdId);

      if (request && request.status === 'pending') {
        const approvals = Array.isArray(request.approvals) ? request.approvals.slice() : [];
        const alreadyApproved = approvals.some((item) => item.memberId === memberId);
        if (!alreadyApproved) {
          approvals.push({
            memberId,
            memberName: member.displayName,
            approvedAt: now
          });
          await collection.doc(request._id).update({
            data: {
              approvals,
              updatedAt: now
            }
          });
          request.approvals = approvals;
          request.updatedAt = now;
        }
      } else {
        const requiredMemberIds = members.map((item) => item._id);
        const approvals = [{
          memberId,
          memberName: member.displayName,
          approvedAt: now
        }];

        const payload = {
          householdId: user.householdId,
          status: 'pending',
          requestedBy: memberId,
          requestedByName: member.displayName,
          approvals,
          requiredMemberIds,
          requiredMembersSnapshot: members.map((item) => ({
            memberId: item._id,
            displayName: item.displayName
          })),
          createdAt: now,
          updatedAt: now
        };

        let addRes;
        try {
          addRes = await collection.add({ data: payload });
        } catch (error) {
          if (error.errCode === -502005 || (error.message && error.message.includes('collection not exists'))) {
            try {
              await db.createCollection(COLLECTIONS.RESET_REQUESTS);
            } catch (createError) {
              if (createError && createError.errCode !== -502006 && createError.errCode !== -502008) {
                console.warn('创建重置申请集合时出现警告:', createError);
              }
            }
            addRes = await collection.add({ data: payload });
          } else {
            throw error;
          }
        }
        request = { _id: addRes._id, ...payload };
      }

      const completion = await maybeCompleteReset(request, members);

      return {
        request: decorateResetRequest(completion.request, members),
        autoCleared: completion.completed,
        clearResult: completion.clearResult || null
      };
    }

    case 'approveReset': {
      const existingRequest = await getLatestResetRequest(user.householdId);
      if (!existingRequest || existingRequest.status !== 'pending') {
        throw new Error('当前没有待确认的重置申请');
      }

      const members = await getHouseholdMembers(user.householdId);
      const collection = db.collection(COLLECTIONS.RESET_REQUESTS);
      const now = getServerDate();
      const memberId = member._id;

      const approvals = Array.isArray(existingRequest.approvals)
        ? existingRequest.approvals.slice()
        : [];

      const alreadyApproved = approvals.some((item) => item.memberId === memberId);
      if (!alreadyApproved) {
        approvals.push({
          memberId,
          memberName: member.displayName,
          approvedAt: now
        });
        await collection.doc(existingRequest._id).update({
          data: {
            approvals,
            updatedAt: now
          }
        });
        existingRequest.approvals = approvals;
        existingRequest.updatedAt = now;
      }

      const completion = await maybeCompleteReset(existingRequest, members);

      return {
        request: decorateResetRequest(completion.request, members),
        autoCleared: completion.completed,
        clearResult: completion.clearResult || null
      };
    }

    case 'cancelReset': {
      const request = await getLatestResetRequest(user.householdId);
      if (!request || request.status !== 'pending') {
        throw new Error('当前没有可以取消的重置申请');
      }

      if (request.requestedBy !== member._id) {
        throw new Error('只有发起人可以取消重置申请');
      }

      const collection = db.collection(COLLECTIONS.RESET_REQUESTS);
      const now = getServerDate();
      await collection.doc(request._id).update({
        data: {
          status: 'cancelled',
          updatedAt: now,
          cancelledAt: now,
          cancelledBy: member._id,
          cancelledByName: member.displayName
        }
      });

      const members = await getHouseholdMembers(user.householdId);
      const updatedRequest = {
        ...request,
        status: 'cancelled',
        updatedAt: now,
        cancelledAt: now,
        cancelledBy: member._id,
        cancelledByName: member.displayName
      };

      return {
        request: decorateResetRequest(updatedRequest, members)
      };
    }

    case 'clearAllData': {
      throw new Error('请通过重置申请流程发起清除操作');
    }

    default:
      throw new Error(`未知action：${action}`);
  }
};
