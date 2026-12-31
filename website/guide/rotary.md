# Rotary and special tools

## Rotary (cups, bottles, tumblers)

A rotary attachment is plugged in instead of the Y motor. The app wraps the design around the object by scaling the Y moves. Set it up in **Laser → Machine settings… → Rotary**:

1. Tick **Rotary on** and choose the type: **Roller** (the object rests on rollers) or **Chuck** (the object is held at one end).
2. Enter the **roller diameter** (roller type) or the **object diameter** (chuck type).
3. **Y travel per rotation**: how far GRBL moves Y (in mm) to turn the roller or chuck exactly once. Put a mark on a test object, click **Test one turn** (laser off) and adjust the value until the object turns exactly once.

While the rotary is on, a **Rotary** badge shows in the toolbar. Turn it off again for flat work.

::: tip
Frame before every rotary job and check that the head does not hit the handle of a mug.
:::

## Find centre (3 points)

For round objects: **Laser → Find centre (3 points)…**. Move the laser (with the positioning beam) to three points on the edge of the object and click **Laser position** for each. The app works out the centre and diameter. Then **Move laser to centre** or **Use as job origin**.

## Print & Cut (align to a printed sheet)

For a printed sheet that needs cutting out, with registration crosses in the corners of the design. Open **Laser → Print & Cut: align to print…**: the steps appear in the side column, with the jog buttons below.

1. Fix the board. The crosses of the design are found by themselves (a layer of the colour `#ff00ff`, or a layer with 3 or 4 crosses). Other marks: select the 2 or 3 objects and click **Use the selected objects as marks**.
2. Click **Go** at the first cross. The laser moves near it and the low-power beam comes on. Step the dot onto the centre of the printed cross and click **Record**. The laser then goes to the next cross by itself.
3. When all are recorded, the app shows how much the print is turned, stretched and out of square, and the area the laser will use. **Fit design to print** bends the whole design onto the print; the crosses are not cut.

Three crosses correct a print or a machine that is slightly stretched or out of square; two only turn and move the design. On the next sheet with the same crosses the laser starts where they were on the last one.

**Reach** is how far the head really travels before it touches the frame. If the job goes past it, the app says how far to move the board and does not align until it fits.

## Move to a click and saved positions

**Laser → Move laser to a click** (Alt+L): click on the bed and the head moves there with the laser off. In the **Move** tab you can save positions (the head position, or typed X/Y) and go back to them, for example the corner of a jig.
