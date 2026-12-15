# mgu-car-expenses

Приложение **«Расходы»** для BMW iDrive 7 / iDrive 8 (MGU), ставится через [MGU Store](https://github.com/robertnisipeanu/mgu-store).

Не связано с BMW AG. Ставится на свой страх и риск (нужен root SSH и уже установленный Store).

## Что умеет (v0.1)

- **Сводка** за месяц: сумма, топливо, ₽/км, пробег и бак
- **Добавить** трату: топливо / мойка / шины / сервис / страховка / парковка / прочее
- **Автозаправка**: рост уровня бака ≥ порога (по умолчанию 3 л) → черновик; подтверждаешь сумму (или цену ₽/л из настроек)
- **Журнал** с удалением
- **Сервис (CBS)**: список Condition Based Service с приборной панели (только чтение)

Данные хранятся на головном устройстве в папке приложения.

## Установка в машине

1. Выложи этот репозиторий на GitHub (публичный) **или** скопируй папку на USB.
2. В Store → **Sources → Add source**:
   - GitHub: `owner/mgu-car-expenses`, канал **Branch** → `main`  
   - или путь/URL к `catalog` / USB с этим деревом (`mgu-repo.json` в корне)
3. Установи **Расходы** (`car_expenses`). Нужен рендерер `idrive7-renderd` (Store обычно уже ставил его с другими приложениями).
4. При необходимости перезапусти головное устройство.
5. В настройках приложения задай **цену литра** и при желании порог заправки.

Сборка пакета идёт **на головном устройстве** (kit + SDK с donor-приложения машины). `oap-sdk` в репозиторий не кладётся.

## Управление на экране

| Кнопка | Действие |
|---|---|
| Вкладка | Сводка → Добавить → Журнал → Сервис (и «Заправка», если есть черновик) |
| Выбор | Категория / строка журнала / подставить цену на черновике |
| Изменить | +₽ (двойное нажатие — сменить шаг; для топлива также шаги литров) |
| Действие | Сохранить / подтвердить заправку / удалить запись |

## Разработка

```text
mgu-car-expenses/
  apps/car_expenses/   # app.json, main.js, store.js, fuel.js
  kit/                 # vendored from cauliflowermossgrape/idrive7-apps (MIT)
  mgu-repo.json        # что читает MGU Store
```

Локально (нужен Python 3 и `oap-sdk`, снятый со своего MGU):

```sh
python3 kit/tools/build.py car_expenses
```

Проверка синтаксиса Node 8:

```sh
node --check apps/car_expenses/main.js
node --check apps/car_expenses/store.js
node --check apps/car_expenses/fuel.js
```

## Kit

Сборка опирается на kit из [idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps). См. `NOTICE` и `LICENSE-kit.txt`.
