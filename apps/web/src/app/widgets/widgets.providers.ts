import type { Provider } from '@angular/core';
import { provideWidget } from '../core/widgets';
import { appsWidget } from './apps/apps.definition';
import { calendarWidget } from './calendar/calendar.definition';
import { goalsWidget } from './goals/goals.definition';
import { habitsWidget } from './habits/habits.definition';
import { helloWidget } from './hello/hello.definition';
import { notesWidget } from './notes/notes.definition';
import { pomodoroWidget } from './pomodoro/pomodoro.definition';
import { remindersWidget } from './reminders/reminders.definition';
import { rssWidget } from './rss/rss.definition';
import { searchWidget } from './search/search.definition';
import { serviceStatusWidget } from './service-status/service-status.definition';
import { shortcutsWidget } from './shortcuts/shortcuts.definition';
import { timersWidget } from './timers/timers.definition';
import { todoWidget } from './todo/todo.definition';
import { weatherWidget } from './weather/weather.definition';

/** The only file that knows every widget. Imported by app.config.ts only. */
export function provideAllWidgets(): Provider[] {
  return [
    provideWidget(appsWidget),
    provideWidget(calendarWidget),
    provideWidget(goalsWidget),
    provideWidget(habitsWidget),
    provideWidget(helloWidget),
    provideWidget(notesWidget),
    provideWidget(pomodoroWidget),
    provideWidget(remindersWidget),
    provideWidget(rssWidget),
    provideWidget(searchWidget),
    provideWidget(serviceStatusWidget),
    provideWidget(shortcutsWidget),
    provideWidget(timersWidget),
    provideWidget(todoWidget),
    provideWidget(weatherWidget),
  ];
}
