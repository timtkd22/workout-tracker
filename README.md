# Workout tracker

A personal workout tracker that runs in the browser and installs to your phone's home screen.
Live at **https://timtkd22.github.io/workout-tracker/**

- Built-in 8-week, 4-day **Back to Fitness** program (dumbbells, bench, pull-up bar, bands, running up to a 5K)
- Log sets, reps, weight, holds and runs; last time's numbers are filled in for you
- Rest timer after each set, hold timers, guided run/walk interval timer, stopwatch
- Progress charts per exercise, workouts per week, full history
- Upload your own programs
- Optional sync between devices through a private GitHub gist

## Program file format

A program is a JSON file. Download the built-in one from **Settings → Program → Download** to use as a template.

```json
{
  "name": "My program",
  "description": "Optional text shown on the home screen.",
  "weeks": 6,
  "days": [
    {
      "name": "Day 1 · Push",
      "minutes": 60,
      "exercises": [
        { "name": "Dumbbell bench press", "type": "strength", "sets": 3, "reps": "8-12", "rest": 90, "notes": "Cues shown under 'How to'." },
        { "name": "Plank", "type": "timed", "sets": 3, "seconds": 45, "rest": 45 },
        { "name": "Easy run", "type": "run", "distance": 5,
          "byWeek": [ { "plan": "Run/walk", "warmup": 300, "repeat": 6, "run": 120, "walk": 60, "cooldown": 300 } ] }
      ]
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `type` | `strength` (weight × reps), `timed` (seconds, with a countdown) or `run` (distance and time). Defaults to `strength`. |
| `sets`, `reps`, `rest` | Target sets, a rep target such as `"10"`, `"8-12"` or `"max"`, and rest in seconds (starts the rest timer). |
| `perSide` | `true` shows "each side". |
| `seconds` | Hold time for `timed` exercises. |
| `warmup`, `repeat`, `run`, `walk`, `cooldown` | For `run` exercises: builds the guided interval timer (all in seconds). |
| `plan` | Text describing the run for that week. |
| `byWeek` | A list of overrides, one per week. Any field above can change week by week; the last entry carries on for later weeks. |
| `id` | Optional. Exercises with the same id share progress charts across programs. Defaults to the name. |
