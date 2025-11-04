const padZero = (value) => (value < 10 ? `0${value}` : value);

const formatDate = (date) => {
  const d = new Date(date);
  const year = d.getFullYear();
  const month = padZero(d.getMonth() + 1);
  const day = padZero(d.getDate());
  return `${year}-${month}-${day}`;
};

module.exports = {
  padZero,
  formatDate
};
