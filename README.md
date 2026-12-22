# Star Conquest

Star Conquest is a turn-based space strategy game that runs in your web browser. Starting from a single home planet, you build up an economy, research better ships, and take over the galaxy before your rivals do.

## [▶ Play Star Conquest](https://86m95d9b42-bot.github.io/Star-Conquest/)

There is nothing to install and no account to create. It works on phones, tablets, and computers. On a phone, hold it upright.

## The goal

Capture the home planet of every rival empire to win. If you lose your own home planet, the game is over.

## How to play

1. **Set up a game.** Choose a galaxy of 12 to 60 planets, 1 to 8 computer rivals, and easy, medium, or hard difficulty. Every galaxy is randomly generated.
2. **Build on your planets.** Tap a planet to open it. Factories earn credits and let the planet build ships. Labs earn technology points. Each planet has a limited number of building slots.
3. **Build ships.** Stronger ships unlock as your technology level rises.
4. **Send out fleets.** Drag from one of your planets to another planet, or use the send fleet button in the planet panel. Choose which ships to send, and check the arrival time before you launch.
5. **End your turn.** Your rivals move, your planets produce, and arriving fleets fight. Battles play out automatically, round by round.

You can only see planets near your own planets and fleets. Fleets that include Scouts see farther.

## Ships

| Ship | Cost | Tech level needed | Attack | Defense | Speed |
| --- | ---: | ---: | ---: | ---: | ---: |
| Scout | 30 | 0 | 1 | 1 | 2.4 |
| Fighter | 60 | 1 | 3 | 2 | 1.8 |
| Cruiser | 150 | 3 | 7 | 6 | 1.3 |
| Dreadnought | 400 | 6 | 18 | 15 | 0.9 |

A fleet travels at the speed of its slowest ship. Each technology level also makes all of your ships 12% stronger in combat.

For the full rules and formulas, see [RULES_AND_MATH.txt](RULES_AND_MATH.txt).

## Saving and offline play

The game saves in your browser, so you can close it and choose **Continue Saved Game** later. Saves stay on that device and are lost if you clear your browser data.

After your first visit, the game also works offline. You can add it to your home screen or install it as an app if your browser supports that.

## Running it locally

The game is plain HTML, CSS, and JavaScript, with no build step or dependencies. From the project folder, start a web server:

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

## Background

Star Conquest is inspired by *Strategic Commander*, a Palm OS game by ZindaWare from the early 2000s. The costs, technology levels, and combat rules are original.
