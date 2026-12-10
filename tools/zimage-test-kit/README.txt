OWNGEN IMAGE-MODEL TEST
=======================

What this is
------------
A quick test of a much better image model (Z-Image-Turbo) on your PC. We want to see two things:
  1. Do the pictures look way better than what OwnGen makes now?
  2. How fast is it on your graphics card?

It does NOT install anything. Everything stays in this folder. Delete the folder when you are done.

What you need
-------------
- Windows 10 or 11 with an NVIDIA graphics card and a current NVIDIA driver
- Internet, and free disk space:  about 8 GB  (about 20 GB if your card has 8 GB or more and you say Yes to the high-quality test)
- Time: the first run downloads a lot. After that the test itself takes roughly 15 to 60 minutes
  depending on your card. A 4 GB card will be the slowest.

How to run it
-------------
1. Right-click the zip, choose "Extract All", and extract it to a short path with enough space (for example D:\OwnGenTest).
   Do not run it from inside the zip.
2. Double-click  START-HERE.bat
3. If Windows shows a blue "Windows protected your PC" box: click "More info", then "Run anyway".
   (The script is plain text; you can open run-test.ps1 in Notepad and read it.)
4. Wait. If the internet drops or the window closes, just double-click START-HERE.bat again.
   It carries on from where it stopped.
5. If your card has 8 GB or more it will ask whether to test the high-quality version as well. Say Y.
6. At the end it opens the "results" folder and makes  OwnGen-ImageTest-Results.zip.

What to send back
-----------------
- OwnGen-ImageTest-Results.zip  (the pictures, REPORT.txt and logs; usually well under 100 MB)
- Your honest opinion: do the pictures look better than OwnGen now? Anything strange?
  (The old OwnGen fox and coffee pictures are the ones to compare with.)

If something goes wrong
-----------------------
Send a photo or copy of the window text, plus the "results" folder if it exists.
Do not close the window while a picture is being made; just wait, the bigger pictures can take a few minutes each on slow cards.

What it uses (all free to use commercially)
-------------------------------------------
- stable-diffusion.cpp (MIT licence) - the engine
- Z-Image-Turbo (Apache 2.0) - the image model, in a compressed format
- Qwen3-4B (Apache 2.0) - the part that reads the prompt
- FLUX VAE ae.safetensors (Apache 2.0) - the part that turns the result into a picture
