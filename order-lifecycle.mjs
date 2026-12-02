const normalize = value => String(value || '').toLowerCase().replace(/ё/g,'е').replace(/[^а-яa-z0-9]+/g,' ').trim();
export function deliveryStage(name) {
  const value=normalize(name);
  if (/возврат|возвращ|невыкуп/.test(value)) return 'returned';
  if (/вручен|получен|выдан|успешно реализовано/.test(value)) return 'received';
  if (/ожидает выдачи|ожидание выдачи/.test(value)) return 'waiting';
  if (/доставлен.*пвз|доставлен.*пункт|в пункте выдачи|прибыл.*пункт|прибыл.*пвз/.test(value)) return 'pickup';
  if (/передан.*достав|заказ отправлен|принят.*сдэк|в пути|передан.*перевоз/.test(value)) return 'shipping';
  return null;
}
export const pickupOverdueSeconds=60*60*60;
