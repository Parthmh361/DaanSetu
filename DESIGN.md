---
name: Sahayogi
description: Donation pages and staff tool for UPAY, in the colours of UPAY's own logo
colors:
  navy: "#14294a"
  navy-2: "#26446f"
  on-navy: "#cbd7e8"
  orange: "#f47b2a"
  blue: "#1a5c9a"
  tint: "#e9f1f9"
  ink: "#1a2436"
  mute: "#536074"
  edge: "#8592a6"
  line: "#dfe5ed"
  canvas: "#f5f7fa"
  white: "#ffffff"
  ok: "#17663e"
  ok-soft: "#dff2e6"
  warn: "#754600"
  warn-soft: "#fdf0d5"
  bad: "#a8271d"
  bad-soft: "#fbe5e2"
  mark: "#2176b5"
  mark-soft: "#74b1e8"
typography:
  hero: { fontFamily: "Anek", fontSize: "40px", fontWeight: 600, lineHeight: 1.15 }
  figure: { fontFamily: "Anek", fontSize: "28px", fontWeight: 600, lineHeight: 1.25 }
  title: { fontFamily: "Anek", fontSize: "22px", fontWeight: 600, lineHeight: 1.25 }
  large: { fontFamily: "Anek", fontSize: "18px", fontWeight: 600, lineHeight: 1.25 }
  base: { fontFamily: "Anek", fontSize: "16px", fontWeight: 400, lineHeight: 1.5 }
  small: { fontFamily: "Anek", fontSize: "14px", fontWeight: 400, lineHeight: 1.5 }
  tiny: { fontFamily: "Anek", fontSize: "13px", fontWeight: 600, lineHeight: 1.5 }
rounded:
  mark: "4px"
  control: "8px"
  surface: "12px"
  pill: "99px"
---

# Design System: Sahayogi

## Overview

A donor who comes from upayngo.org should see at once that this page belongs to UPAY. So navy, orange and blue come from UPAY's logo. The rest is quiet: white surfaces, thin lines, one typeface.

All values live in `public/style.css`, in the block at the top. `src/colors.js` reads them from there for the PDF and Word files. `test/look.test.js` fails if a colour is written anywhere else, or if a text cannot be read on its ground.

## Colors

One colour, one job.

- **Navy**: the menu, the head of every donor page, headings, and the main button of a page.
- **Orange**: giving money. The button that leads to a payment and the step numbers. Never for anything else in the staff pages.
- **Blue**: links, the focus ring, bars in charts (`mark`; `mark-soft` is the period before).
- **Tint**: something is chosen, or this is the place where a person decides.
- **Green, amber, red**: done, waiting, needs care. The words always say it too.

## Typography

Anek by Ek Type, Mumbai (Open Font License, `public/fonts/OFL.txt`), in two weights: 400 and 600. The PDF uses the same family with its Hindi letters. Word files use Calibri, because staff change them on their own computers. Staff pages use 15px as the base. No other sizes than the seven above; only the start page has a larger headline.

## Layout

Space in steps of 4px. Text lines stay under 80 letters (`56ch` in Anek). Today opens with the money of the day and fourteen bars, then what the app did alone as numbers, then one question with the next three as small cards. On a wide screen ideas and what worked stand in a side column.

Three widths: from 1080px two columns, from 860px one column beside the menu, below that one column with the menu at the bottom, under the thumb. On a phone a table of three or more columns becomes small blocks, the button to pay stays at the foot of the screen, and a report is decided after all of it. Buttons and fields are at least 44px high on touch screens, with letters of 16px, because an iPhone zooms in on smaller ones.

## Components

- **Question**: the only tinted surface of a page. A sentence, one line of reason, and two or three answers as full-width buttons. Rare answers come after a tap on “Other answers”.
- **Button**: white for most things, `pri` (navy) for the main step, `give` (orange) for giving money.
- **Badge** and **note**: `ok`, `warn`, `bad`, or plain. In a list the badge stands at the right end of its line.
- **Bars**: `mark` is now, or the people we asked; `mark-soft` is before, or the people we did not ask. Every bar has its number in words beside it or on touch.
- **Card**: an icon on a soft square, a name, at most one short line. Everything else is behind it. No fold-outs (`details`) anywhere, and filters are buttons in one line, not a drop-down.
- **Side panel**: what is behind a card. It slides in from the right, on a phone from below, and the page behind stays where it was. Escape, the cross or a click beside it closes it.
- **Icons**: line icons (Lucide, ISC licence, `public/ui/icons.js`), always with the word.
- **Motion**: in the staff pages only feedback and the side panel, under 0.4 seconds. The start page explains the app with moving scenes: each plays once when it comes into view, the chat can be paused, and with “reduce motion” everything simply stands there.
- **Thread**: the orange line on the start page. It is the donation, and it follows the reader.
- **Bridge**: the arch of the icon, only at the foot of the donate and sign-in pages.

## Do's and Don'ts

- Do add a new colour only with a new job, at the top of `style.css`.
- Don't put a box inside a box, a coloured strip on one side of a box, or a small label above a heading.
