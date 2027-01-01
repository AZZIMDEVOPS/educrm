# MEC ONE Design Spec v1

Dec 26, 2026 · @Matiyas Tim

Five screens carry the phase 1 admissions work: Pipeline, Family record, New enquiry, My day and Dashboard. The designs are in the `screens` folder, as HTML with a picture of each, and this document says how each one behaves. All names and figures in the mock-ups are made up. Scope and rules come from the [product specification](product-spec.md) and the school’s own spec of 22 December 2026.

## Build order

1. Shared layout, colours and parts, with sign-in and roles.
2. New enquiry and the Family record, because every other screen reads what they save.
3. Pipeline, with stage moves going through one service.
4. My day, once tasks and response clocks exist.
5. Dashboard, last, when there is real data to count.

For each step, use that screen’s section below with its HTML file. The HTML shows layout and styling only. Buttons, filters and the match check do nothing there, so build their behaviour from this document.

## Shared rules

- **Menu:** the side menu holds My day, Pipeline, Families, New enquiry and Dashboard. Add Settings for the Super Admin. On a phone it becomes a bottom bar.
- **First screen:** officers land on My day. The Head of Admissions and Leadership land on Dashboard.
- **Search:** by name, phone, estate, child or intake, from the Pipeline and My day headers.
- **Numbers open lists:** every count on every screen is a link to the records behind it. Leadership sees counts only, so their numbers do not link.
- **Clocks:** they count working hours only. They always show words as well as colour.
- **Loading and errors:** show grey placeholders in the shape of the content. If a save fails, keep what was typed and say what to do next.
- **Access:** follow the roles table in the product specification. Hide what a role cannot use, and enforce it on the server too.
- **Formats:** Nairobi time, 12-hour clock, day before month, phones stored as +254 and nine digits.

### Colours

Design: [colours-and-type.html](screens/colours-and-type.html), picture: [colours-and-type.png](screens/colours-and-type.png)


| Name | Value | Use |
| --- | --- | --- |
| Purple | #5422A8 | Main buttons, chart bars, links |
| Deep purple | #34146B | Side menu |
| Blue | #2457C5 | Current menu item, possible matches |
| Purple tint | #F0EAFB | Selected items, initials |
| Ink | #1B1533 | Text |
| Muted | #5E5873 | Second-line text |
| Line | #E3DFEE | Borders |
| Page | #F6F5FA | Background |
| On track | #5E5873 on #EFEDF5 | Time in hand |
| Due soon | #7A4700 on #FFF0D4 | Last quarter of the target |
| Overdue | #A61B12 on #FDECEA | Target missed, document missing |
| Done | #17613F on #E3F4EB | Verified, agreed, released |

### Type and size

| Text | Size and line height (px) | Weight |
| --- | --- | --- |
| Page title | 26 / 34 | 600 |
| Headline figure | 28 / 36 | 600 |
| Section title | 17 / 24 | 600 |
| Names | 14 / 22 | 600 |
| Buttons | 14 | 500 |
| Reading text and tables | 13 / 20 | 400 |
| Labels | 12 / 18 | 400 |

The typeface is Poppins. Cards have a 12 px corner radius, a 1 px border and no shadow. Buttons are 44 px tall, and form fields 48 px.

## 1. Pipeline

Design: [pipeline.html](screens/pipeline.html), picture: [pipeline.png](screens/pipeline.png)


The Head of Admissions and officers use this to see where every child stands and move them on. It covers school capabilities 2.4 and 2.11.

- **Stage strip:** nine counts, New to Enrolled. Choosing one brings that stage to the left of the board.
- **Card:** child, grade, first source, guardian, owner’s initials and the next step. The next step carries the clock.
- **Order in a column:** overdue first, then due soonest.
- **Filters:** section, intake, owner and source. Counts change with the filters, and the filters stay in the page address so a view can be shared.
- **Moving a card:** one stage at a time. If something is missing, the card returns and a message names it, for example “Add Amani’s birth certificate first”.
- **Without dragging:** the Move stage button on the family record does the same job, for keyboard and phone users.
- **Offer issued:** holds a place, and refuses when the grade is full. The card then shows when the offer lapses.
- **Enrolled:** asks for the admission number typed from OnlineSMIS. MEC ONE never makes one up.
- **Lost and Waitlisted:** these are exits below the board, not columns. Lost needs one reason from the list in the product specification (PIP-04).
- **Empty column:** “No one at this stage”.

## 2. Family record

Design: [family-record.html](screens/family-record.html), picture: [family-record.png](screens/family-record.png)


One page answers who this family is, what has happened and what is next. It covers capabilities 2.1, 2.5, 2.9 and 2.10.

- **Next step bar:** always at the top, one per family, the soonest due. “Done, set next step” cannot close until a new step and date are set.
- **Children on the right:** each child has a separate application with its own stage, documents and next step. Two children can be at different stages.
- **History in the middle:** calls, emails, visits, notes and changes for the whole family, newest first. Load 20 at a time.
- **Write a message:** starts from a template in English or Kiswahili, and goes to the release list rather than straight to the parent.
- **Documents:** missing, to check, verified or rejected with a reason. Opening a file is logged.
- **Consent:** admissions replies and school news are separate. Show who agreed, when and to which wording. A stop request turns off every channel and an officer cannot undo it.
- **First source:** set once and never overwritten. Later contacts are listed under it.
- **Handover note:** required when the owner changes.
- **Privacy:** opening the record is logged. There is no field for health or disciplinary information.

## 3. New enquiry

Design: [new-enquiry.html](screens/new-enquiry.html), picture: [new-enquiry.png](screens/new-enquiry.png)


Staff use this for calls, walk-ins, open days, referrals and anything else that does not arrive by itself. It covers capabilities 2.2 and 2.12. A walk-in should take under a minute.

- **Phone comes first:** 0700, 254700 and +254700 are saved as the same number. The match check runs as soon as the number is complete.
- **Possible match:** the officer picks “Same family” or “Different family”. Nothing merges by itself. Matches on name and estate alone are shown as weak.
- **Channel buttons:** the last field changes with the channel, to an event, a referral code or who took the call. “Another way” records channels that are not connected yet, such as Facebook or WhatsApp.
- **Required:** channel, phone, guardian, grade, intake and the first consent tick. The rest can wait.
- **Consent:** the officer reads the statement aloud. The two ticks are separate, and the news tick always starts empty.
- **On save:** the family’s current owner gets it, otherwise the next officer on that section’s rota. Calls and walk-ins start at Contacted. Website, QR and email enquiries start at New with a response clock.
- **Reception tablet:** the same form without the menu. Offline, it saves on the tablet, shows “Saved here, will send when back online”, and checks for matches after sending.
- **Front Office view:** a match shows only that the family exists and who owns it, because reception sees only its own entries.

## 4. Tasks: My day

Design: [my-day.html](screens/my-day.html), picture: [my-day.png](screens/my-day.png)

Design: [my-day-phone.html](screens/my-day-phone.html), picture: [my-day-phone.png](screens/my-day-phone.png)


This is an officer’s work list for the day, worst first. It covers capabilities 2.6 and 2.7 and the approval queue.

- **Answer these first:** new enquiries with no reply from a person, nearest to or furthest past their target.
- **Follow-ups:** overdue, then today, oldest first. Finishing one asks for the result and the next step.
- **Call:** opens the dialler on a phone, then a short log with the result. On a computer it opens the log.
- **Messages to release:** each message shows the person, channel, template and full text. Release sends it, and Edit opens it.
- **Quiet hours:** a message released between 9 PM and 7 AM, or on a public holiday, waits for the next morning and says so. A deliberate override is logged.
- **Visits today:** Arrived marks attendance and adds it to the family history.
- **Head of Admissions view:** the same page for the whole team, with an owner filter and anything close to its target.
- **Nothing to do:** “All caught up. Your next follow-up is Thursday at 10:00 AM.”

## 5. Dashboard

Design: [dashboard.html](screens/dashboard.html), picture: [dashboard.png](screens/dashboard.png)


The Head of Admissions and Leadership use this to see demand, progress, places and response times. It covers most of the nine admissions reports. The weekly digest and activity feed are separate.

| Part | What it counts |
| --- | --- |
| Enquiries | Applications created for the intake. Two children count as two |
| Still open | Not enrolled, waitlisted or lost |
| Answered within target | First replies by a person inside the target, out of all first replies due |
| How far families get | Everyone who ever reached each stage, including those lost later |
| Where they come from | By first source. Conversion is enrolled divided by enquiries |
| Places left | Places, minus accepted and enrolled, minus offers still held |
| Why families were lost | One reason per closed application |
| First reply | Median working time from arrival to first reply by a person |

- **Year one:** show no targets or year-on-year arrows. There is no baseline yet, and the page says so.
- **Filters:** intake and section change every part at once.
- **Places by grade:** choosing a section opens its grades. Capacity is typed in by hand each term.
- **Export:** PDF for management and Excel for further work. Each export is logged.
- **Leadership view:** the same page without officer names or links to families.

## Phone and tablet

My day is drawn for a phone because that is where officers will use it most. The other screens reflow: the side menu becomes a bottom bar, columns stack, and the board shows one stage at a time. On the family record, the next step and children come before the history. Test at 390, 820 and 1440 px wide.

## Assumptions to confirm

These were chosen so the design could be finished. Changing any of them changes settings or a small part of a screen.

| Topic | What the design assumes | Who decides |
| --- | --- | --- |
| Response targets | One per channel, in Settings. The mock-ups show no official figure | Head of Admissions |
| Warning point | The clock turns amber in the last quarter of the target and alerts the Head of Admissions | Head of Admissions |
| Automatic thank-you | None by email, because the school wants a person to release every message. The website form thanks the parent on screen | School |
| Who releases messages | The officer who owns the family | Head of Admissions |
| Ways to write out | Email only in phase 1. Families without email get a call | Matiyas |
| How long an offer holds a place | Set per offer | Head of Admissions |
| Places | Set per grade and term | Head of Admissions |
| Lost reasons | The product specification’s list. The mock-up shows the four most common | Head of Admissions |

Decided on 26 December 2026: build the emails as the mock-ups show, and keep the immunisation record as a document. No other health information is kept. Matiyas will check both with the school later.
