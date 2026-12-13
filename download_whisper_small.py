"""Install the public multilingual Whisper Small weights, using a verified local cache when available."""
import argparse
from pathlib import Path
from shutil import copyfile
from time import time
from download_voice_models import download

SOURCE = "https://huggingface.co/Systran/faster-whisper-small/resolve/536b066/"
FILES = {"config.json": 2370, "model.bin": 483546902, "tokenizer.json": 2203239, "vocabulary.txt": 459861}


def install(target, cache):
    target.mkdir(parents=True, exist_ok=True)
    for name, size in FILES.items():
        path = target / name
        if path.is_file() and path.stat().st_size == size:
            continue
        source = cache / name
        if source.is_file() and source.stat().st_size == size:
            copyfile(source, path)
        else:
            path.unlink(missing_ok=True)
            download(SOURCE + name + "?download=true&fresh=" + str(int(time())), path)
        if path.stat().st_size != size:
            raise ValueError(f"Invalid size for Whisper Small {name}.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--target", type=Path, default=Path("models/whisper-small"))
    parser.add_argument("--cache", type=Path, default=Path("models/whisper-small"))
    arguments = parser.parse_args()
    install(arguments.target, arguments.cache)
