// visualizer_tap.exe — captures the audio of a process (and its child processes) via WASAPI
// process loopback, computes a log-frequency spectrum plus a downsampled waveform, and writes
// them to stdout ~30x/second. This lets the visualizer react to ONLY the app's own audio,
// never the rest of the system, with no virtual audio device to install.
//
// Usage: visualizer_tap.exe <target-pid>
// Output per frame (one line): b0,b1,...,b71;w0,w1,...,w255   (values 0-255)
// It stops when its stdin closes (parent exited) or on error.

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <wrl/implements.h>
#include <io.h>
#include <fcntl.h>
#include <cstdio>
#include <cstdint>
#include <cmath>
#include <algorithm>
#include <atomic>
#include <thread>

#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "mmdevapi.lib")

using namespace Microsoft::WRL;

static const int FFT_N = 2048;
static const int BINS = 72;
static const int WAVE = 256;
static const int RATE = 48000;
static const float MIN_HZ = 30.0f;
static const float MAX_HZ = 16000.0f;
static const float MIN_DB = -100.0f;
static const float MAX_DB = -30.0f;
static const float PI = 3.14159265358979f;

static std::atomic<bool> g_running{true};

// Ring buffer of mono samples (newest at the end logically).
static float g_ring[FFT_N];
static int g_pos = 0;

static void pushSample(float s) {
  g_ring[g_pos] = s;
  g_pos = (g_pos + 1) % FFT_N;
}

// Completion handler for ActivateAudioInterfaceAsync.
class Handler : public RuntimeClass<RuntimeClassFlags<ClassicCom>, FtmBase, IActivateAudioInterfaceCompletionHandler> {
public:
  HANDLE done;
  HRESULT result = E_FAIL;
  ComPtr<IAudioClient> client;
  Handler() { done = CreateEvent(nullptr, FALSE, FALSE, nullptr); }
  STDMETHOD(ActivateCompleted)(IActivateAudioInterfaceAsyncOperation* op) override {
    HRESULT hr = E_FAIL;
    ComPtr<IUnknown> unk;
    op->GetActivateResult(&hr, &unk);
    result = hr;
    if (SUCCEEDED(hr) && unk) unk.As(&client);
    SetEvent(done);
    return S_OK;
  }
};

static void fft(float* re, float* im, int n) {
  for (int i = 1, j = 0; i < n; i++) {
    int bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { std::swap(re[i], re[j]); std::swap(im[i], im[j]); }
  }
  for (int len = 2; len <= n; len <<= 1) {
    float ang = -2.0f * PI / len;
    float wr = cosf(ang), wi = sinf(ang);
    for (int i = 0; i < n; i += len) {
      float cr = 1, ci = 0;
      for (int k = 0; k < len / 2; k++) {
        int a = i + k, b = i + k + len / 2;
        float vr = re[b] * cr - im[b] * ci;
        float vi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - vr; im[b] = im[a] - vi;
        re[a] += vr; im[a] += vi;
        float ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

static void emitFrame() {
  static float re[FFT_N], im[FFT_N], mag[FFT_N / 2];
  // Copy the ring in order (oldest..newest), apply a Hann window.
  for (int i = 0; i < FFT_N; i++) {
    float s = g_ring[(g_pos + i) % FFT_N];
    float w = 0.5f * (1.0f - cosf(2.0f * PI * i / (FFT_N - 1)));
    re[i] = s * w;
    im[i] = 0.0f;
  }
  fft(re, im, FFT_N);
  const int half = FFT_N / 2;
  for (int i = 0; i < half; i++) mag[i] = sqrtf(re[i] * re[i] + im[i] * im[i]) * 2.0f / FFT_N;

  const float nyq = RATE / 2.0f;
  char line[6144];
  int p = 0;
  for (int bi = 0; bi < BINS; bi++) {
    float f0 = MIN_HZ * powf(MAX_HZ / MIN_HZ, (float)bi / BINS);
    float f1 = MIN_HZ * powf(MAX_HZ / MIN_HZ, (float)(bi + 1) / BINS);
    int lo = std::max(0, std::min(half - 1, (int)(f0 / nyq * half)));
    int hi = std::max(lo + 1, std::min(half, (int)(f1 / nyq * half)));
    float m = 0.0f;
    for (int j = lo; j < hi; j++) m = std::max(m, mag[j]);
    float db = 20.0f * log10f(m + 1e-9f);
    int v = (int)((db - MIN_DB) / (MAX_DB - MIN_DB) * 255.0f);
    v = std::max(0, std::min(255, v));
    p += sprintf_s(line + p, sizeof(line) - p, bi ? ",%d" : "%d", v);
  }
  line[p++] = ';';
  for (int i = 0; i < WAVE; i++) {
    int idx = (g_pos + (int)((int64_t)i * FFT_N / WAVE)) % FFT_N;
    int w = 128 + (int)(g_ring[idx] * 127.0f);
    w = std::max(0, std::min(255, w));
    p += sprintf_s(line + p, sizeof(line) - p, i ? ",%d" : "%d", w);
  }
  line[p++] = '\n';
  fwrite(line, 1, p, stdout);
  fflush(stdout);
}

int wmain(int argc, wchar_t** argv) {
  if (argc < 2) { fprintf(stderr, "usage: visualizer_tap <pid>\n"); return 2; }
  DWORD pid = (DWORD)_wtoi(argv[1]);
  _setmode(_fileno(stdout), _O_BINARY);

  // Exit when the parent closes our stdin.
  std::thread watch([] {
    char c;
    while (fread(&c, 1, 1, stdin) == 1) { /* ignore */ }
    g_running = false;
  });
  watch.detach();

  HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  if (FAILED(hr)) { fprintf(stderr, "CoInitialize failed %08x\n", hr); return 1; }

  AUDIOCLIENT_ACTIVATION_PARAMS params = {};
  params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
  params.ProcessLoopbackParams.TargetProcessId = pid;
  params.ProcessLoopbackParams.ProcessLoopbackMode = PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;

  PROPVARIANT pv = {};
  pv.vt = VT_BLOB;
  pv.blob.cbSize = sizeof(params);
  pv.blob.pBlobData = reinterpret_cast<BYTE*>(&params);

  ComPtr<Handler> handler = Make<Handler>();
  ComPtr<IActivateAudioInterfaceAsyncOperation> op;
  hr = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient), &pv, handler.Get(), &op);
  if (FAILED(hr)) { fprintf(stderr, "ActivateAudioInterfaceAsync failed %08x\n", hr); return 1; }
  WaitForSingleObject(handler->done, INFINITE);
  if (FAILED(handler->result) || !handler->client) { fprintf(stderr, "activate result %08x\n", handler->result); return 1; }
  ComPtr<IAudioClient> client = handler->client;

  WAVEFORMATEX fmt = {};
  fmt.wFormatTag = WAVE_FORMAT_PCM;
  fmt.nChannels = 2;
  fmt.nSamplesPerSec = RATE;
  fmt.wBitsPerSample = 16;
  fmt.nBlockAlign = fmt.nChannels * fmt.wBitsPerSample / 8;
  fmt.nAvgBytesPerSec = fmt.nSamplesPerSec * fmt.nBlockAlign;
  fmt.cbSize = 0;

  // 200ms buffer, shared-mode loopback. Periodicity must be 0 for process loopback.
  hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, 2000000, 0, &fmt, nullptr);
  if (FAILED(hr)) { fprintf(stderr, "Initialize failed %08x\n", hr); return 1; }

  ComPtr<IAudioCaptureClient> capture;
  hr = client->GetService(IID_PPV_ARGS(&capture));
  if (FAILED(hr)) { fprintf(stderr, "GetService failed %08x\n", hr); return 1; }

  hr = client->Start();
  if (FAILED(hr)) { fprintf(stderr, "Start failed %08x\n", hr); return 1; }

  DWORD lastEmit = GetTickCount();
  for (int i = 0; i < FFT_N; i++) g_ring[i] = 0.0f;

  while (g_running) {
    UINT32 packet = 0;
    capture->GetNextPacketSize(&packet);
    while (packet > 0) {
      BYTE* data = nullptr;
      UINT32 frames = 0;
      DWORD flags = 0;
      if (FAILED(capture->GetBuffer(&data, &frames, &flags, nullptr, nullptr))) break;
      if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) || !data) {
        for (UINT32 i = 0; i < frames; i++) pushSample(0.0f);
      } else {
        const int16_t* s = reinterpret_cast<const int16_t*>(data);
        for (UINT32 i = 0; i < frames; i++) {
          float m = (s[2 * i] + s[2 * i + 1]) * 0.5f / 32768.0f;
          pushSample(m);
        }
      }
      capture->ReleaseBuffer(frames);
      capture->GetNextPacketSize(&packet);
    }
    DWORD now = GetTickCount();
    if (now - lastEmit >= 33) { lastEmit = now; emitFrame(); }
    Sleep(5);
  }

  client->Stop();
  CoUninitialize();
  return 0;
}
