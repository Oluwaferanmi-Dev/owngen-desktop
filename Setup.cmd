@echo off
cd /d "%~dp0"
runtime\python.exe -m pip install torch==2.5.1 torchvision==0.20.1 --index-url https://download.pytorch.org/whl/cu118 || goto fail
runtime\python.exe -m pip install diffusers==0.32.2 transformers==4.48.3 accelerate==1.3.0 huggingface_hub==0.28.1 safetensors==0.5.3 numpy==1.26.4 || goto fail
runtime\python.exe download.py || goto fail
echo Setup complete. Open OwnGen.exe.
pause
exit /b 0
:fail
echo Setup failed. Check the message above and retry.
pause
exit /b 1
