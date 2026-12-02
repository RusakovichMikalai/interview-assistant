## Purpose

Shows the candidate a short, relevant answer hint right after the interviewer asks a question, based on the live transcript and the candidate's prepared material.

## ADDED Requirements

### Requirement: Prepared interview context
Before a session the user SHALL be able to load a CV, a vacancy description and free-form notes (for example STAR stories prepared in another tool). This context SHALL be included in every hint request.

#### Scenario: Context used
- **WHEN** the CV contains a project and the interviewer asks about relevant experience
- **THEN** the hint references that project

### Requirement: Hint trigger modes
The user SHALL choose one trigger mode: by hotkey only, automatically after every interviewer turn, or automatically only after interviewer turns detected as questions. A hotkey SHALL request a hint at any time regardless of the mode.

#### Scenario: Auto on question
- **WHEN** the mode is "questions only" and the interviewer finishes a question
- **THEN** a hint request starts without user action

#### Scenario: Not a question
- **WHEN** the mode is "every turn" and the interviewer turn is not a question
- **THEN** no hint is shown and the previous hint stays visible

#### Scenario: Manual hotkey
- **WHEN** the user presses the hint hotkey
- **THEN** a hint request starts for the latest interviewer turn

### Requirement: Early start
A hint request SHALL start after 300 ms of interviewer silence, before the segment is finalized. If the interviewer continues speaking, the request SHALL be cancelled and restarted after the next pause.

#### Scenario: Interviewer resumes
- **WHEN** a request started after a pause and the interviewer keeps talking
- **THEN** the request is cancelled and its partial hint is discarded

### Requirement: Hint format and timing
A hint SHALL be shown as 3 to 5 short bullets in the interview language and SHALL stream in as it is generated. The first bullet SHALL start appearing within 1.8 seconds after the interviewer stops speaking on the reference setup.

#### Scenario: Streaming bullets
- **WHEN** the model returns the answer
- **THEN** bullets appear token by token, not after the whole answer is ready

#### Scenario: Hint in the Linux band (Linux only)
- **WHEN** the hint window sits in the Linux capture-free band
- **THEN** the hint keeps the same format and prompt as elsewhere (not shortened for the band), the part that does not fit and earlier hints scroll inside the band by hotkey (the transcript lives in the chat window left of the hints), and the window never grows into the shared area

#### Scenario: New hint is easy to find
- **WHEN** a new hint starts streaming while the user has scrolled elsewhere in the hint window
- **THEN** the window jumps at once (no animation) to the start of the new hint, its first line has a soft background highlight, and the view does not move again while the rest of the hint streams in

#### Scenario: Hint feed
- **WHEN** hints of a session arrive one after another
- **THEN** the hint window shows them as a feed, oldest first, newest at the bottom; only the newest hint has its first line highlighted; the scroll hotkeys move through the feed

#### Scenario: Hint feed holds 10 hints
- **WHEN** the 11th hint of a session starts
- **THEN** the oldest hint leaves the hint window, so it shows at most 10 hints; the removed hint stays in the saved session history

#### Scenario: Diagram on request
- **WHEN** the interviewer asks to draw or show a diagram, the architecture, an integration or how components and services interact
- **THEN** the hint holds 3 to 5 bullets and a connection diagram of at most 8 components drawn left to right (callers left, stores and external services right), each arrow labelled with what is passed; the diagram is drawn at a fixed natural size (node boxes 18 px high, node text 11 px, label text 10 px) and is never scaled up, even when it is lower than the hint window, its width follows its proportions; a diagram wider than the window scrolls sideways inside its own box (mouse wheel or hotkey, acting on the diagram at least partly in view), plain text never scrolls sideways; other answers stay plain bullets

### Requirement: Transcript and hint history
The application SHALL show a live transcript with role labels and SHALL keep earlier hints of the session scrollable. Session data SHALL stay on the device and SHALL be deleted on request.

#### Scenario: Delete session
- **WHEN** the user deletes a session
- **THEN** its transcript, hints and audio buffers are removed from disk
