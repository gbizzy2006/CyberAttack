function isFresh(saved, now, maxHours) {
  const hoursOld = (now - saved) / (1000 * 60 * 60);
  return hoursOld < maxHours;
}

module.exports = { isFresh };