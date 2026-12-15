# Расходы (`car_expenses`)

Учёт расходов на BMW с iDrive 7 / 8 через MGU Store.

## Сигналы

| Что | Интерфейс |
|---|---|
| Пробег, бак, запас хода | `KombiIF.statusRangeTankStatus` |
| CBS | `KombiInterface_2.cbsDataServiceList` / `cbsDataSBA` |

Заправка: рост `fluidLevelFuelTank` на ≥ порога из настроек (по умолчанию 3 л), в том числе между запусками (последний уровень бака хранится в `expenses.json`).

## Файлы

- `app.json` — манифест, экраны, настройки
- `main.js` — UI и кнопки
- `store.js` — журнал на диске
- `fuel.js` — детектор заправки
