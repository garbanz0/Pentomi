# Rewind one button in Kiln

[Watch the silent walkthrough](walkthrough.mp4) · 30 seconds

The recording uses a disposable copy of [Kiln](../examples/kiln/index.html), a two-page shop. The button started out clay red. The developer tried blue, then green, and added a **View bag** link that appears after a click. We want the old colour and the new behaviour.

| Time | What happens |
| --- | --- |
| 0:00 | Choose **Inspect** in the browser and select **Add to bag**. The basket stays empty while you inspect the button. |
| 0:03 | Choose **Rewind**. Drag the ring anticlockwise through blue to the first save. Only this button turns clay red during preview. |
| 0:09 | Hold **Space** to see the current green. Release it to return to the earlier colour. |
| 0:10 | Choose **Review restore** and switch to Pentomi. The proposed edit changes the background in `assets/studio.css` from `#223d31` to `#a23a20`. The `.action` rule also applies on the bag page. |
| 0:15 | Save any open editor changes. Tick **Apply to all matches** and choose **Confirm restore**. |
| 0:17 | Reload the site. Click **Add to bag** and follow the new **View bag** link. The basket contains one £24 cup. **Clear bag** now has the same clay red background. |
| 0:22 | Choose **Undo restore** in Pentomi. Check the reverse change, tick **Apply to all matches** and choose **Confirm undo**. |
| 0:27 | Reload. Both buttons are green again. The cup is still in the basket. |

## Try it on your Mac

Copy `examples/kiln` to a fresh folder. In your copy of [the stylesheet](../examples/kiln/assets/studio.css), change the `.action` background to `#a23a20` and save. In Pentomi, choose **Open project**, select the copied folder and choose **Start preview**.

Select **button#add** in Pentomi. Once its first version appears, save the background as `#294caa` and wait for the count to reach two. Save `#223d31` and wait for three versions before reloading. Follow the recording. The example already includes the current **View bag** behaviour.
