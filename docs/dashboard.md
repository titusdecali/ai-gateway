# The dashboard

The dashboard is at `/admin`. This page covers the parts that are not obvious from the screen: the Overview page, written reports, the language, and the theme.

## Overview

The Overview page answers "what did we spend, and where did it go?" for one date range.

- **Totals.** Spend, calls, error rate, and fallback rate for the range.
- **Vs previous.** Each total shows its change against the range of the same length just before it. Seven days are compared with the seven days before them. Turn it off with the **Vs previous** switch.
- **Highlights.** Small cards name the largest changes, for example spend that is above the previous range, an error rate that went up, or one model that takes most of the spend. A card appears only when there is something to say.
- **Usage over time.** A line of spend or calls per day (or per hour on a short range). A dashed line shows the previous range. The page reads new numbers every 15 seconds while its tab is visible.
- **By namespace.** One line per namespace, or bars side by side per day. Pick with the two buttons above the chart. The chart names the eight namespaces with the most spend. The rest are added up as "N more namespaces". Calls with no registered namespace are shown as "No namespace".
- **Rank lists.** Namespaces, actors (people and agents), and models, by spend or by calls.

Filters are stored in the address, so a link to the page shows the same view.

## Reports

A report is a short text about the numbers on the Overview page: what changed against the previous range, where the money goes, and what to check next. Under the report, a person can ask questions about the same numbers.

Reports are **off by default.** An admin turns them on in **Settings**, and may pick the model. With no model picked, the gateway uses the `fast-smart` tier, then `cheapest`.

What to know before you turn it on:

- **It costs money.** A model writes each report and each answer. The call is logged under the namespace `gateway.insights`, with the person who asked as the caller. A report on a mid-priced model costs about one cent.
- **It sends data to a provider.** The gateway sends the page's numbers and names to the model's provider: namespaces, people, agents, models, spend, and counts. It sends no prompt or answer text. The gateway does not hold any.
- **A model wrote it.** A report can state a wrong figure. Check a figure against the page before you act on it.
- **Limits.** Each person may ask for 30 answers an hour. A question is at most 2,000 characters. Viewers and up may ask. Only an admin may turn reports on or off.
- **Nothing is kept.** Closing the panel clears the report and the questions. The log keeps only the usual row for each call.

The report is written in the dashboard's language.

## Language

The dashboard shows English or Korean. The first visit follows the browser's preferred language. The button at the top right switches it, and the choice is kept in the browser.

These stay in English in both languages: names a person typed (namespaces, labels, people), model and provider ids, tier ids, log values such as a status or an error code, and the gateway's own error messages.

To add or fix Korean text, edit the files in `packages/dashboard/src/locales/ko/`. The English sentence is the key. A sentence with no Korean shows in English.

## Theme

The dashboard is dark by default. The button at the top right switches between dark and light. **Settings** also has "Follow the system". The choice is kept in the browser.

## After an upgrade

A dashboard tab that was open before an upgrade keeps running the old code. Reload the tab after you upgrade the gateway.
