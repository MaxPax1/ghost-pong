# Generates the coach's voice lines once with ElevenLabs. The key stays on this PC
# (C:\Users\maksm\elevenlabs-key.txt) and is never shipped with the game.
# Usage: python tools/make-voice.py [line_id ...]   (no ids = only lines that are missing)
import json, os, sys, urllib.request
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
cfg = json.load(open(os.path.join(root, 'tools', 'voice-lines.json'), encoding='utf-8'))
key = open(os.path.expanduser('~/elevenlabs-key.txt')).read().strip()
ids = sys.argv[1:] or [k for k in cfg['lines'] if not os.path.exists(os.path.join(root, 'voice', k + '.mp3'))]
for k in ids:
    body = json.dumps({'text': cfg['lines'][k], 'model_id': cfg['model']}).encode()
    req = urllib.request.Request(f"https://api.elevenlabs.io/v1/text-to-speech/{cfg['voice']}?output_format=mp3_44100_96",
                                 data=body, headers={'xi-api-key': key, 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req) as r: data = r.read()
    open(os.path.join(root, 'voice', k + '.mp3'), 'wb').write(data)
    print(k, len(data))
