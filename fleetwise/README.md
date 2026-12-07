# Fleetwise fleet management

## Start it

Install [Node.js](https://nodejs.org) 20 or newer, then double-click **start-fleetwise.bat** (or run `npm.cmd install` once and `npm.cmd start`). Open http://localhost:3000 and keep the black window open while using Fleetwise.

The first start prints the administrator password **once**. Write it down, then change it under profile → **Settings** → **Change password**. Forgot it? Stop Fleetwise and run `npm.cmd run reset-admin`.

Station accounts have no password at first. Open **Stations & reports** and click a station's padlock to set one. The usernames are central, station01, station02, and so on.

## Where records are saved

- **On one computer:** in `backend/data`, using a built-in PostgreSQL. Copy that folder while Fleetwise is stopped to make a backup. It is never uploaded to GitHub.
- **Published:** in a PostgreSQL server. Set `NODE_ENV=production`, `DATABASE_URL`, and `ADMIN_PASSWORD` in the hosting service. The site must use HTTPS.

Opening index.html directly still works as a demo (admin / admin123, station01 / station123), but it saves in that browser only.

The administrator can view and manage the organization fleet. Station accounts can view records assigned to their station and log repairs for those units. Assign the station name on each asset profile using the same name as the sign-in option.

Administrators can use **Stations & reports** to review each station's assigned vehicles and repair reports, send feedback to a selected station, and generate monthly or station summary drafts. The admin notification bell lists new station-submitted maintenance reports and administrator messages the station has not read; opening a notification takes the admin to that station's detail page. Unread report and message counts appear on station details until the relevant report is opened or the station reads its message. Station accounts see their own vehicles, can log repairs, and have a **Notifications** view for administrator messages and report requests addressed to their station. Replacement planning, organization-wide totals, and other stations' records are hidden from station accounts.

Administrators can add or delete stations in **Stations & reports**. Click a station name or **View details** to open a dedicated station page with assigned vehicles and repair history. Distance between reports is estimated from successive odometer readings, and each vehicle shows its latest recorded odometer. Added stations become options for asset assignment, reports, feedback, and station login. The station login username is the station name in lowercase with spaces and punctuation removed; the demo password is station123. Deleting a station reassigns its vehicles to Unassigned and removes that station's feedback.

Administrators can select **Request report** on a station card. Multiple requests can be pending at the same station. Each appears in the station's **Notifications** feed and **Create report** tab. The notification bell opens this feed for station users; opening it marks new admin messages and requests as read. A request's **Start report** button links the form to that exact request. The form also lets staff choose a request or submit a general report. Saving completes only the linked request; the others stay pending.

The station menu separates **My vehicles**, **Create report**, and **Report history**. Vehicle cards show the last report date, days since that report, report count, total repair spend, and overdue/under-repair status. Create report starts a new maintenance report. Report history lists all reports submitted by that station, newest first; each report has a details view with its maintenance fields and any supported receipt photo. The form includes car, date, odometer, category, cost, description, and receipt photo. Photo text autofill depends on experimental browser OCR support; the attached photo and form can still be used without OCR.

## Included

- Inside station details, a left-side menu switches between Vehicles, Messages, Reports, and Report requests. Notifications open the matching section. On narrow screens, the menu wraps above the content.

- Station staff can **Reply** to administrator messages in Notifications. Replies stay under the original message and show whether the administrator has read them. The admin bell and station cards count unread replies; opening the station's Messages section marks that station's replies read. Other stations cannot reply to or view the conversation.
- The administrator's fleet table has an **All stations** dropdown that works together with search, type, and status filters. Registered stations and existing vehicle assignments are included, with **Unassigned** available when needed.
- Station details show each pending request in its own box with a **Cancel request** button beside its instructions. The header and station cards keep **Request another report** available. Cancelling affects only the selected request and keeps its history; other requests stay pending.
- **Request report** opens a form for instructions before sending. The administrator can review the pending instructions inside the station details; the receiving station sees them in Notifications, Create report, and the maintenance report form. Older requests without instructions retain the original reminder.
- Blue and white responsive interface.
- Dashboard fleet counts now reflect only vehicles and motorcycles entered in the register; no fixed TEA baseline figures are shown.
- Asset registration for procurement, donations, and transfers.
- Per asset acquisition details, station, estimated replacement cost, and useful economic life.
- Repair entries with cost, funding source, and days out of service.
- Choosing **Other** under repair category reveals a required **Specify repair category** box. The entered category is saved and shown in report details, repair history, and downloads.
- Repair form has **Take a photo** and **Choose an image** actions. Tesseract.js OCR reads receipt/work-order images in the browser and attempts to prefill date, odometer, category, cost, and description. It loads the OCR library and English data from jsDelivr on first use, so internet access is required. Review OCR values before saving.
- Monthly and station report drafts are data-driven summaries generated locally from logged fleet and repair records. They are not connected to an AI model in this prototype.
- Alerts when a unit has one year or less of useful life, or repair costs reach 75% of the estimated replacement cost. Costs at or above replacement cost are high risk.
- Disposal records that remove an asset from active inventory while retaining its history.
- Fleet inventory shows the latest maintenance report date, category, and description for each vehicle.
- Administrator delete action for correcting mistaken asset entries; deleting an asset also removes its repair records after confirmation.
- Shared records for all stations, saved in PostgreSQL.

## Understanding the source

The source files are separated by purpose: index.html contains the page structure and form fields, styles.css controls colors and layout, theme.css adds dark colors and appearance settings, theme.js remembers and applies the selected mode before the page is drawn, auth.js handles sign-in, and app.js handles fleet records and dashboard updates. Comments mark the main sections and explain the key functions.

## How the server works

- [`backend/server.js`](backend/server.js) sends the website and answers its requests.
- [`backend/records.js`](backend/records.js) decides who may see or change each record.
- [`backend/accounts.js`](backend/accounts.js) handles sign-in and passwords.
- [`backend/tables.sql`](backend/tables.sql) lists the database tables.
- [`sync.js`](sync.js) runs in the browser: it sends changes and checks for new ones every 10 seconds.
- [`backend/assistant.js`](backend/assistant.js) is the RAG assistant. It finds matching passages in the saved documents, then an AI model on Groq answers using only those passages. Set `GROQ_API_KEY` in the hosting service (or `backend/.env`); without it, the matching passages are shown instead. Vehicle and repair records are never sent.
