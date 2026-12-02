const transitions = {
  new: ['review','needs_info','rejected'],
  review: ['confirmed','handed_off','needs_info','rejected'],
  confirmed: ['handed_off','resolved','needs_info','rejected'],
  handed_off: ['review','resolved','needs_info'],
  needs_info: ['review','rejected'],
  resolved: ['review'],
  rejected: []
};
const labels = {
  new: 'Нове', review: 'На розгляді', confirmed: 'Підтверджене',
  handed_off: 'Передано відповідальній стороні', resolved: 'Вирішене',
  rejected: 'Відхилене', needs_info: 'Потребує уточнення'
};
const noticeTypes = {
  review: 'in_review', confirmed: 'confirmed', handed_off: 'handed_off',
  resolved: 'resolved', rejected: 'rejected', needs_info: 'needs_info'
};
function canTransition(from, to) { return (transitions[from] || []).includes(to); }
module.exports = { transitions, labels, noticeTypes, canTransition };
