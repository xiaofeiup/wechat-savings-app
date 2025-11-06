const DEFAULT_TAGS = [
  { value: 'housing', label: '住房', isDefault: true },
  { value: 'electronics', label: '电子设备', isDefault: true },
  { value: 'travel', label: '出行', isDefault: true },
  { value: 'food', label: '餐饮', isDefault: true },
  { value: 'other', label: '其他', isDefault: true }
];

let householdTagsCache = null;
let lastFetchTimestamp = 0;
const CACHE_TTL = 60 * 1000; // 1 minute

const normalizeTags = (tags) => {
  if (!Array.isArray(tags)) {
    return DEFAULT_TAGS.slice();
  }

  const map = new Map(DEFAULT_TAGS.map((tag) => [tag.value, { ...tag }]));

  tags.forEach((tag) => {
    if (!tag || !tag.value) {
      return;
    }
    const value = String(tag.value);
    const label = String(tag.label || value);
    map.set(value, {
      value,
      label,
      isDefault: !!tag.isDefault
    });
  });

  return Array.from(map.values());
};

const fetchHouseholdTags = async () => {
  const now = Date.now();
  if (householdTagsCache && now - lastFetchTimestamp < CACHE_TTL) {
    return householdTagsCache;
  }

  try {
    const { result } = await wx.cloud.callFunction({
      name: 'planService',
      data: { action: 'fetchTags' }
    });

    const tags = Array.isArray(result && result.tags) ? result.tags : [];
    const normalized = normalizeTags(tags);
    householdTagsCache = normalized;
    lastFetchTimestamp = now;
    return normalized;
  } catch (error) {
    console.error('加载家庭标签失败，使用默认标签', error);
    householdTagsCache = DEFAULT_TAGS.slice();
    lastFetchTimestamp = now;
    return householdTagsCache;
  }
};

module.exports = {
  DEFAULT_TAGS,
  fetchHouseholdTags
};
