import { useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';

import { View, Text, TextInput, Pressable, useCSSVariable } from '@/tw';
import { useMemoRecorder } from '@/hooks/useMemoRecorder';

export interface InputBarHandlers {
  onSendText: (text: string) => void;
  onPickImage: (uri: string, mimeType: string) => void;
  // v0.12 §5.2: wavPath is the raw 16kHz WAV the pipeline transcribes — discarded
  // once whisper.rn has run, kept only transiently (see useMemoRecorder's own note).
  onVoiceMemoRecorded: (localAudioPath: string, wavPath: string, durationMs: number) => void;
}

// v0.11 D7: text/camera/mic capture, all offline-capable — nothing here blocks on
// connectivity, the sync engine's push loop uploads whenever the desktop is next
// reachable (ADR-0009: capture never depends on the laptop being on).
export function InputBar({ onSendText, onPickImage, onVoiceMemoRecorded }: InputBarHandlers) {
  const [text, setText] = useState('');
  const recorder = useMemoRecorder();
  const iconColor = useCSSVariable('--muted-foreground');
  const primaryColor = useCSSVariable('--primary');
  const dangerColor = useCSSVariable('--destructive');

  const send = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    onSendText(trimmed);
    setText('');
  };

  const pickFromCamera = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return;
    const result = await ImagePicker.launchCameraAsync({ quality: 0.8 });
    const asset = result.assets?.[0];
    if (asset) onPickImage(asset.uri, asset.mimeType ?? 'image/jpeg');
  };

  const pickFromLibrary = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return;
    const result = await ImagePicker.launchImageLibraryAsync({ quality: 0.8 });
    const asset = result.assets?.[0];
    if (asset) onPickImage(asset.uri, asset.mimeType ?? 'image/jpeg');
  };

  const toggleRecording = async () => {
    if (recorder.isRecording) {
      const memo = await recorder.stop();
      if (memo) onVoiceMemoRecorded(memo.localAudioPath, memo.wavPath, memo.durationMs);
    } else {
      await recorder.start();
    }
  };

  return (
    <View className="flex-row items-end gap-2 px-3 py-2 border-t border-border bg-background">
      <Pressable onPress={() => void pickFromCamera()} className="p-2" accessibilityLabel="Take photo">
        <Ionicons name="camera-outline" size={24} color={iconColor} />
      </Pressable>
      <Pressable onPress={() => void pickFromLibrary()} className="p-2" accessibilityLabel="Choose photo">
        <Ionicons name="image-outline" size={24} color={iconColor} />
      </Pressable>
      <TextInput
        value={text}
        onChangeText={setText}
        placeholder="Capture a thought…"
        placeholderTextColor={iconColor}
        className="flex-1 bg-muted rounded-full px-4 py-2 text-foreground max-h-24"
        multiline
      />
      {text.trim() ? (
        <Pressable onPress={send} className="p-2" accessibilityLabel="Send">
          <Ionicons name="arrow-up-circle" size={28} color={primaryColor} />
        </Pressable>
      ) : (
        <Pressable onPress={() => void toggleRecording()} className="p-2" accessibilityLabel="Record voice memo">
          <Ionicons
            name={recorder.isRecording ? 'stop-circle' : 'mic'}
            size={28}
            color={recorder.isRecording ? dangerColor : primaryColor}
          />
        </Pressable>
      )}
      {recorder.error && <Text className="text-destructive text-xs">{recorder.error}</Text>}
    </View>
  );
}
