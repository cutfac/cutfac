import AVFoundation
import Speech

// The Electron bridge sends mono 16-bit PCM at 16 kHz on stdin. Only the transcript goes to stdout.
@main
struct Dictation {
    static func main() async {
        let audio = FileHandle.standardInput.readDataToEndOfFile()
        guard CommandLine.arguments.count >= 2, !audio.isEmpty, audio.count <= 16_000 * 2 * 60,
              audio.count.isMultiple(of: 2),
              let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000,
                                         channels: 1, interleaved: false),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: UInt32(audio.count / 2)),
              let samples = buffer.int16ChannelData?[0] else { exit(1) }
        buffer.frameLength = buffer.frameCapacity
        _ = audio.copyBytes(to: UnsafeMutableBufferPointer(start: samples, count: Int(buffer.frameLength)))
        let locale = Locale(identifier: CommandLine.arguments[1])
        let terms = Array(CommandLine.arguments.dropFirst(2))
        do {
            if #available(macOS 26, *) {
                print(try await transcribe(buffer, locale, terms))
            } else {
                print(try await legacy(buffer, locale, terms))
            }
        } catch {
            exit(1)
        }
    }

    @available(macOS 26, *)
    static func transcribe(_ audio: AVAudioPCMBuffer, _ locale: Locale, _ terms: [String]) async throws -> String {
        guard let supported = await DictationTranscriber.supportedLocale(equivalentTo: locale) else { exit(2) }
        let transcriber = DictationTranscriber(locale: supported, preset: .longDictation)
        if let download = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            try await download.downloadAndInstall()
        }
        let context = AnalysisContext()
        context.contextualStrings[.general] = terms
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        try await analyzer.setContext(context)
        async let text = transcriber.results.reduce(into: "") { result, part in
            result += String(part.text.characters)
        }
        let input = AsyncStream<AnalyzerInput> { stream in
            stream.yield(AnalyzerInput(buffer: audio))
            stream.finish()
        }
        if let end = try await analyzer.analyzeSequence(input) {
            try await analyzer.finalizeAndFinish(through: end)
        } else {
            await analyzer.cancelAndFinishNow()
        }
        return try await text
    }

    static func legacy(_ audio: AVAudioPCMBuffer, _ locale: Locale, _ terms: [String]) async throws -> String {
        guard let recognizer = SFSpeechRecognizer(locale: locale),
              recognizer.supportsOnDeviceRecognition else { exit(2) }
        let status = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
        guard status == .authorized else { exit(3) }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        request.addsPunctuation = true
        request.taskHint = .dictation
        request.contextualStrings = terms
        request.append(audio)
        request.endAudio()
        return try await withCheckedThrowingContinuation { continuation in
            recognizer.recognitionTask(with: request) { result, error in
                if let result, result.isFinal {
                    continuation.resume(returning: result.bestTranscription.formattedString)
                } else if let error {
                    continuation.resume(throwing: error)
                }
            }
        }
    }
}
