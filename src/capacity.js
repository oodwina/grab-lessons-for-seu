// The 55 redacted add responses show the envelope, not the original wording.
// Match complete, unambiguous phrases. Never use the broad recorder hint here.
// The return value is a fixed label suitable for inclusion in a redacted report.
function matchCapacityReply(httpStatus, body, hasLab = false) {
  if (httpStatus !== 200 || !body || typeof body !== 'object' || Array.isArray(body) ||
      !Object.hasOwn(body, 'code') || body.code !== 500 ||
      !Object.hasOwn(body, 'data') || body.data !== null ||
      !Object.hasOwn(body, 'msg') || typeof body.msg !== 'string' || body.msg.length > 80) return '';
  // Unknown business fields can contradict the apparent reason. Only allow
  // ancillary transport metadata in addition to the observed response fields.
  if (Object.keys(body).some(k => !['code', 'data', 'msg', 'timestamp', 'time', 'traceId', 'requestId'].includes(k))) return '';
  const text = body.msg.trim().replace(/[。！!.]$/, '').trim();
  // Accept a fixed failure prefix only. Never strip arbitrary text or a second cause.
  const reason = text.replace(/^选课失败[，,:：！!。]\s*/, '');
  if (hasLab && /^(?:该|本|此)?实验班(?:已满|课?容量(?:不足|已满))$/.test(reason)) return reason;
  const phrases = [
    '课容量已满', '课容量不足', '课程容量已满', '课程容量不足', '容量已满',
    '选课人数已满', '选课人数已达上限', '选课人数已达到上限', '人数已满',
    '教学班已满', '教学班已满员', '教学班人数已满', '教学班容量已满', '教学班容量不足',
    '课程已满', '课程已满员', '课程人数已满', '课程名额已满', '课程已选满',
    '选课名额已满', '课余量不足', '课程余量不足', '已满员', '已满额',
  ];
  for (const phrase of phrases) {
    if (reason === phrase) return phrase;
    if (/^(课程|教学班|选课人数|课容量)/.test(phrase)) {
      for (const prefix of ['该', '此', '本']) if (reason === prefix + phrase) return prefix + phrase;
    }
  }
  return '';
}
if (typeof module !== 'undefined' && module.exports) module.exports = matchCapacityReply;
