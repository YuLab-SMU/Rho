# Studio menus on Windows

On December 23, 2026 a person using City Rides reported that **More tools**
and **Answered 3/3** did nothing. We reproduced both failures in Chrome on
Windows with the 0.5.35 npm application and a disposable copy of the bundled
bike-share project. Its selected conversation had six steps.

## Two different failures

Opening a file from **Views** and then clicking **+** beside its tab reached
a different menu from the one covered by the existing test. **More tools**
expanded the group, but the click reached the menu and closed it. The toggle
now stops the click locally. Selecting **Sessions** still closes the menu.

Clicking **Answered** set the browser’s open flag. The parent clipped the
list, so a pointer at the first step reached the page underneath. Removing
the clip fixed desktop widths. At 320 pixels the button wrapped to the left
and most of the list extended off screen. In narrow layouts the list now
aligns with the bar.

## Checks

The Windows source build used Node 24.15.0 and Plugins `042fa14`.
The Studio files and process tests passed all 15 cases with no skips.
The browser test expands and collapses **More tools** with a mouse and
keyboard, selects **Sessions**, checks that a step can receive a click,
closes the list with Escape and reopens it with Enter. At 320 pixels it
clicks an earlier step and checks that replay can return to the present.
We also inspected the list at 480 and 1440 pixels. These checks cover the
local build. They do not establish behavior on other operating systems.
