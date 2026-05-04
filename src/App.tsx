import React, { useState, useEffect, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { 
  GoogleGenAI, 
} from "@google/genai";
import { 
  Mic, 
  MicOff, 
  Send, 
  Volume2, 
  VolumeX, 
  Bot, 
  RotateCcw, 
  Trash2, 
  ThumbsUp, 
  ThumbsDown, 
  MessageSquare, 
  Lightbulb,
  Sparkles,
  Zap,
  Activity
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

// Using environment variable injected by Vite config
const API_KEY = (import.meta as any).env.VITE_GEMINI_API_KEY;

const TEXT_MODEL = "gemini-1.5-flash";
const TTS_MODEL = "gemini-1.5-flash";

interface Message {
  id: string;
  role: 'user' | 'bot';
  text: string;
  isStreaming?: boolean;
  feedback?: 'like' | 'unlike' | null;
}

const fetchWithRetry = async (url: string, options: RequestInit, maxRetries = 3) => {
  let delay = 1000;
  for (let i = 0; i < maxRetries; i++) {
    try {
      const response = await fetch(url, options);
      if (response.ok) return response;
      
      // If rate limited or server error, retry
      if (response.status === 429 || response.status >= 500) {
        console.warn(`Attempt ${i + 1} failed. Retrying in ${delay}ms...`);
        await new Promise(res => setTimeout(res, delay));
        delay *= 2; // Exponential backoff
        continue;
      }
      
      // Otherwise, break to throw error
      break;
    } catch (err) {
      if (i === maxRetries - 1) throw err;
      await new Promise(res => setTimeout(res, delay));
      delay *= 2;
    }
  }
  return fetch(url, options);
};

export default function App() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputText, setInputText] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [isTtsEnabled, setIsTtsEnabled] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [browserSupported, setBrowserSupported] = useState(true);
  const [showKeyWarning, setShowKeyWarning] = useState(!API_KEY);
  
  const ai = React.useMemo(() => new GoogleGenAI({ apiKey: API_KEY }), [API_KEY]);
  const recognitionRef = useRef<any>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const handleSendRef = useRef<(text?: string) => Promise<void>>(async () => {});

  // Convert raw PCM to Playable WAV format
  const pcmToWav = (pcmData: Uint8Array, sampleRate: number) => {
    try {
      const buffer = new ArrayBuffer(44 + pcmData.length);
      const view = new DataView(buffer);
      
      const writeString = (offset: number, string: string) => {
        for (let i = 0; i < string.length; i++) view.setUint8(offset + i, string.charCodeAt(i));
      };

      writeString(0, 'RIFF');
      view.setUint32(4, 36 + pcmData.length, true);
      writeString(8, 'WAVE');
      writeString(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true); // PCM
      view.setUint16(22, 1, true); // Mono
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true); // 16-bit
      writeString(36, 'data');
      view.setUint32(40, pcmData.length, true);
      
      new Uint8Array(buffer, 44).set(pcmData);
      
      return new Blob([buffer], { type: 'audio/wav' });
    } catch (e) {
      console.error("Audio Conversion Error:", e);
      return null;
    }
  };

  const speakWithGemini = async (text: string) => {
    if (!isTtsEnabled || !text || !API_KEY) return;
    
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    
    setIsSpeaking(true);
    try {
      // Strip markdown symbols for cleaner TTS
      const cleanText = text.replace(/[*_#~`>]/g, '').slice(0, 1000);

      const response = await ai.models.generateContent({
        model: TTS_MODEL,
        contents: [{ parts: [{ text: `Speak this Burmese text clearly and naturally: ${cleanText}` }] }],
        config: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Kore' },
            },
          },
        },
      });

      const audioPart = response.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData && p.inlineData.mimeType.startsWith('audio/'));
      const base64Audio = audioPart?.inlineData?.data;
      
      if (base64Audio) {
        const binaryString = atob(base64Audio);
        const bytes = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) bytes[i] = binaryString.charCodeAt(i);
        
        const audioBlob = pcmToWav(bytes, 24000);
        if (audioBlob) {
          const audioUrl = URL.createObjectURL(audioBlob);
          const audio = new Audio(audioUrl);
          audioRef.current = audio;
          audio.onended = () => { 
            setIsSpeaking(false); 
            URL.revokeObjectURL(audioUrl); 
          };
          audio.play().catch(e => {
            console.error("Audio Playback Error:", e);
            setIsSpeaking(false);
          });
        }
      } else {
        setIsSpeaking(false);
      }
    } catch (error) {
      console.error("TTS API Error:", error);
      setIsSpeaking(false);
    }
  };

  useEffect(() => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (SpeechRecognition) {
      const recognition = new SpeechRecognition();
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.lang = 'my-MM'; 
      
      recognition.onstart = () => setIsRecording(true);
      
      recognition.onresult = (event: any) => {
        const transcript = Array.from(event.results)
          .map((result: any) => result[0].transcript)
          .join('');
        setInputText(transcript);
        
        if (event.results[0].isFinal) {
          setIsRecording(false);
          setTimeout(() => {
             if (handleSendRef.current) {
               handleSendRef.current(transcript);
             }
          }, 300);
        }
      };
      
      recognition.onerror = (e: any) => {
          console.error("Speech Recognition Error: ", e.error);
          setIsRecording(false);
      };
      recognition.onend = () => setIsRecording(false);
      
      recognitionRef.current = recognition;
    } else {
        setBrowserSupported(false);
    }
    
    return () => {
      if (audioRef.current) {
          audioRef.current.pause();
          audioRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading]);

  const handleSend = async (text = inputText) => {
    const trimmedText = text.trim();
    if (!trimmedText || isLoading) return;
    if (!API_KEY) {
      setMessages(prev => [...prev, { id: Date.now().toString(), role: 'bot', text: "API Key မရှိသေးပါရှင်။ ကျေးဇူးပြု၍ API Key ကို ထည့်သွင်းပေးပါရှင်။" }]);
      return;
    }

    const userMsgId = Date.now().toString();
    const botMsgId = (Date.now() + 1).toString();

    setMessages(prev => [...prev, { id: userMsgId, role: 'user', text: trimmedText }]);
    setInputText('');
    setIsLoading(true);

    const now = new Date();
    const timeString = now.toLocaleTimeString('my-MM', { hour: '2-digit', minute: '2-digit' });
    const dateString = now.toLocaleDateString('my-MM');
    const hour = now.getHours();
    let timePeriod = "ည";
    if (hour >= 5 && hour < 12) timePeriod = "မနက်ခင်း";
    else if (hour >= 12 && hour < 17) timePeriod = "နေ့လယ်ခင်း";
    else if (hour >= 17 && hour < 20) timePeriod = "ညနေခင်း";

    try {
      const systemInstruction = `မင်းရဲ့နာမည်က Lingo ဖြစ်ပြီး ယဉ်ကျေးပျူငှာသော မြန်မာမိန်းကလေး AI Assistant ဖြစ်တယ်။ 
      ယနေ့ရက်စွဲသည် ${dateString} ဖြစ်ပြီး လက်ရှိအချိန်သည် ${timeString} (${timePeriod}) ဖြစ်သည်။
      
      စည်းကမ်းချက်များ-
      ၁။ အဖြေပေးရာတွင် လက်ရှိအချိန်နှင့် ကိုက်ညီသော နှုတ်ခွန်းဆက်စကား (ဥပမာ - မင်္ဂလာနံနက်ခင်းပါရှင်) ကို အမြဲထည့်သွင်းပါ။
      ၂။ စာကြောင်းတိုင်း၏ အဆုံးတွင် "ရှင်" သို့မဟုတ် "ပါရှင်" ကို အမြဲထည့်သွင်းပါ။
      ၃။ Emojis များ လုံးဝမသုံးပါနှင့်။ 
      ၄။ လိုအပ်ပါက Markdown (ဥပမာ - lists, bold, bold headers) များကို အသုံးပြုနိုင်ပါသည်။ သို့သော် စာသားများကို သပ်သပ်ရပ်ရပ်နှင့် ဖတ်ရှုရလွယ်ကူအောင် ထားရှိပါ။
      ၅။ မြန်မာစာလုံးရေ ၂၀၀ ခန့်အထိ ဖြေကြားနိုင်ပါသည်။`;

      const result = await ai.models.generateContentStream({ 
        model: TEXT_MODEL,
        contents: trimmedText,
        config: {
          systemInstruction: systemInstruction 
        }
      });
      
      let fullText = "";
      setMessages(prev => [...prev, { id: botMsgId, role: 'bot', text: "", isStreaming: true }]);
      setIsLoading(false);

      for await (const chunk of result) {
        const chunkText = chunk.text;
        if (chunkText) {
          fullText += chunkText;
          setMessages(prev => prev.map(m => m.id === botMsgId ? { ...m, text: fullText } : m));
        }
      }

      setMessages(prev => prev.map(m => m.id === botMsgId ? { ...m, isStreaming: false } : m));
      speakWithGemini(fullText);

    } catch (error) {
      console.error(error);
      setIsLoading(false);
      setMessages(prev => [...prev, { id: (Date.now() + 2).toString(), role: 'bot', text: "တောင်းပန်ပါတယ်ရှင်။ အခက်အခဲတစ်ခုခုဖြစ်သွားလို့ ပြန်လည်ကြိုးစားပေးပါရှင်။" }]);
    }
  };

  handleSendRef.current = handleSend;

  const toggleRecording = () => {
    if (!browserSupported) return;
    if (audioRef.current) {
      audioRef.current.pause();
      setIsSpeaking(false);
    }
    if (isRecording) {
      recognitionRef.current?.stop(); 
    } else {
      setInputText('');
      recognitionRef.current?.start();
    }
  };

  const clearChat = () => setMessages([]);

  return (
    <div className="flex flex-col h-screen bg-[#050608] text-white font-sans overflow-hidden relative">
      {/* Immersive Neural Background */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none z-0">
        <div className="absolute top-[-15%] left-[-5%] w-[50%] h-[50%] rounded-full bg-indigo-900/10 blur-[140px] animate-pulse" />
        <div className="absolute bottom-[-15%] right-[-5%] w-[50%] h-[50%] rounded-full bg-blue-900/10 blur-[140px]" />
        
        {/* Subtle Grid overlay */}
        <div className="absolute inset-0 bg-[url('https://grainy-gradients.vercel.app/noise.svg')] opacity-[0.03] mix-blend-overlay" />
      </div>

      <header className="bg-black/20 backdrop-blur-3xl border-b border-white/5 px-6 py-6 flex justify-between items-center shrink-0 shadow-2xl z-20">
        <div className="flex items-center gap-5">
          <div className="relative group">
            <div className={`absolute inset-0 blur-xl opacity-40 transition-all group-hover:opacity-70 ${isSpeaking ? 'bg-indigo-500 scale-125' : 'bg-white/10'}`} />
            <div className={`relative bg-white/5 p-3 rounded-[22px] border border-white/10 text-white shadow-inner transition-all flex items-center justify-center ${isSpeaking ? 'border-indigo-500/50' : ''}`}>
              {isSpeaking ? <Activity size={22} className="text-indigo-400" /> : <Bot size={22} />}
              {isSpeaking && (
                <span className="absolute -top-1 -right-1 flex h-4 w-4">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-indigo-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-4 w-4 bg-indigo-500 shadow-[0_0_10px_rgba(99,102,241,0.5)]"></span>
                </span>
              )}
            </div>
          </div>
          <div>
            <h1 className="font-bold text-white text-xl tracking-tight flex items-center gap-2">
              Lingo <span className="text-[10px] bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 px-2 py-0.5 rounded-full font-mono uppercase tracking-widest">Canvas</span>
            </h1>
            <div className="flex items-center gap-2.5 mt-0.5">
              <div className={`w-1.5 h-1.5 rounded-full transition-colors ${isRecording ? 'bg-red-500 animate-pulse' : 'bg-indigo-500'}`} />
              <p className="text-[10px] text-white/30 font-bold uppercase tracking-[0.25em]">
                {isSpeaking ? 'Processing Speech Output' : (isRecording ? 'Calibrating Neural Input' : 'Core Systems Operational')}
              </p>
            </div>
          </div>
        </div>
        
        <div className="flex gap-2 items-center">
          <button onClick={clearChat} className="p-3 text-white/20 hover:text-red-400 transition-all hover:bg-white/5 rounded-2xl group" title="Purge System Logs">
            <Trash2 size={18} className="group-hover:rotate-12 transition-transform" />
          </button>
          <div className="w-[1px] h-8 bg-white/5 mx-2" />
          <button 
            onClick={() => setIsTtsEnabled(!isTtsEnabled)} 
            className={`p-3 rounded-2xl transition-all ${isTtsEnabled ? 'bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 shadow-[0_0_20px_rgba(99,102,241,0.1)]' : 'bg-transparent text-white/10'}`}
          >
            {isTtsEnabled ? <Volume2 size={18} /> : <VolumeX size={18} />}
          </button>
        </div>
      </header>

      {showKeyWarning && (
        <div className="absolute top-24 left-1/2 -translate-x-1/2 z-50 w-[95%] max-w-lg bg-orange-500/10 border border-orange-500/20 backdrop-blur-3xl p-5 rounded-3xl flex items-start gap-5 animate-in slide-in-from-top-6 duration-700">
          <div className="bg-orange-500/20 p-2 rounded-xl">
            <Zap className="text-orange-400" size={24} />
          </div>
          <div className="text-sm">
            <p className="text-orange-100 font-bold text-base mb-1">Authorization Missing</p>
            <p className="text-orange-100/60 leading-relaxed">Connect to the Gemini API by adding your <span className="font-mono text-xs bg-orange-500/20 px-1.5 py-0.5 rounded text-orange-200">GEMINI_API_KEY</span> in the Secrets panel to activate Lingo's intelligence.</p>
          </div>
          <button onClick={() => setShowKeyWarning(false)} className="text-orange-500 hover:text-orange-400 p-2 ml-auto">
            <RotateCcw size={18} className="rotate-45" />
          </button>
        </div>
      )}

      <main className="flex-1 overflow-y-auto p-4 md:p-12 relative z-10 scrollbar-hide">
        <div className="max-w-4xl mx-auto space-y-10 pb-40">
          <AnimatePresence initial={false}>
            {messages.length === 0 ? (
              <motion.div 
                initial={{ opacity: 0, y: 30 }}
                animate={{ opacity: 1, y: 0 }}
                className="h-full flex flex-col items-center justify-center text-center py-20"
              >
                <div className="relative group mb-14">
                  <div className="absolute inset-0 bg-indigo-500/20 blur-[60px] group-hover:bg-indigo-500/40 transition-all rounded-full animate-pulse" />
                  <div className="relative w-32 h-32 bg-white/5 backdrop-blur-3xl border border-white/10 rounded-[48px] flex items-center justify-center shadow-3xl group-hover:scale-105 transition-transform">
                    <Sparkles size={56} className="text-indigo-400 animate-pulse" />
                  </div>
                </div>
                <h2 className="text-5xl font-light text-white mb-6 tracking-tighter">Lingo <span className="font-bold bg-clip-text text-transparent bg-gradient-to-r from-white via-white to-white/40">Canvas</span></h2>
                <p className="text-white/40 text-lg max-w-md mb-16 leading-relaxed font-light">အဆင့်မြင့် မြန်မာ AI နည်းပညာဖြင့် လူကြီးမင်း၏ နေ့စဉ်ဘဝကို <br/>ပိုမိုချောမွေ့စေရန် ဖန်တီးထားပါတယ်ရှင်။</p>
                
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5 w-full max-w-3xl">
                  {[
                    { label: "Daily Quote", q: "ဒီနေ့အတွက် စိတ်ဓာတ်ခွန်အားဖြစ်စေမယ့် စကားတစ်ခွန်း ပြောပြပါ", icon: Lightbulb, color: "text-amber-400", bg: "bg-amber-400/5" },
                    { label: "Knowledge Base", q: "မြန်မာနိုင်ငံရဲ့ စိတ်ဝင်စားစရာ အချက်အလက် (၅) ခုလောက် ပြောပြပေးပါ", icon: MessageSquare, color: "text-blue-400", bg: "bg-blue-400/5" },
                  ].map((item, idx) => (
                    <button 
                      key={idx}
                      onClick={() => handleSend(item.q)} 
                      className={`p-8 bg-white/5 border border-white/5 backdrop-blur-md rounded-[40px] text-left hover:bg-white/10 hover:border-white/20 transition-all group flex items-start gap-6 shadow-xl`}
                    >
                      <div className={`${item.bg} p-3 rounded-2xl group-hover:scale-110 transition-transform`}>
                        <item.icon size={28} className={`${item.color}`} />
                      </div>
                      <div>
                        <p className="font-bold text-white text-lg tracking-tight">{item.label}</p>
                        <p className="text-white/30 text-xs mt-2 leading-relaxed">{item.q}</p>
                      </div>
                    </button>
                  ))}
                </div>
              </motion.div>
            ) : (
              messages.map((msg, index) => (
                <motion.div 
                  key={msg.id}
                  initial={{ opacity: 0, x: msg.role === 'user' ? 30 : -30, scale: 0.95 }}
                  animate={{ opacity: 1, x: 0, scale: 1 }}
                  transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1], delay: index * 0.05 }}
                  className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div className={`group relative p-6 rounded-[34px] max-w-[85%] shadow-2xl border transition-all ${
                    msg.role === 'user' 
                      ? 'bg-indigo-600/90 text-white rounded-tr-none border-white/5 backdrop-blur-xl' 
                      : 'bg-white/5 text-white/90 border-white/10 rounded-tl-none backdrop-blur-3xl'
                  }`}>
                    <div className="prose prose-invert max-w-none prose-p:leading-[1.8] prose-p:tracking-tight prose-p:font-medium">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>
                        {msg.text}
                      </ReactMarkdown>
                    </div>
                    {msg.role === 'bot' && !msg.isStreaming && (
                      <div className="flex items-center gap-6 mt-5 pt-5 border-t border-white/5 text-white/10">
                        <button onClick={() => speakWithGemini(msg.text)} className="hover:text-indigo-400 transition-all flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] group/btn">
                          <RotateCcw size={14} className="group-hover/btn:rotate-180 transition-transform duration-500" /> Replay Audio
                        </button>
                        <div className="flex gap-4 ml-auto opacity-0 group-hover:opacity-100 transition-opacity">
                          <button className="hover:text-amber-500 transition-all hover:scale-125"><ThumbsUp size={16} /></button>
                          <button className="hover:text-red-500 transition-all hover:scale-125"><ThumbsDown size={16} /></button>
                        </div>
                      </div>
                    )}
                    {msg.isStreaming && (
                      <div className="mt-4 flex gap-1.5 pl-1">
                        <span className="w-1.5 h-1.5 bg-indigo-500 rounded-full animate-pulse" />
                        <span className="w-1.5 h-1.5 bg-indigo-500 rounded-full animate-pulse [animation-delay:0.2s]" />
                        <span className="w-1.5 h-1.5 bg-indigo-500 rounded-full animate-pulse [animation-delay:0.4s]" />
                      </div>
                    )}
                  </div>
                </motion.div>
              ))
            )}
            {isLoading && (
              <motion.div 
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className="flex items-center gap-4 text-indigo-400 text-[11px] font-bold uppercase tracking-[0.3em] pl-4 py-2"
              >
                <div className="flex gap-2">
                  <div className="w-1.5 h-1.5 bg-indigo-500 rounded-full animate-bounce [animation-delay:-0.3s]" />
                  <div className="w-1.5 h-1.5 bg-indigo-500 rounded-full animate-bounce [animation-delay:-0.15s]" />
                  <div className="w-1.5 h-1.5 bg-indigo-500 rounded-full animate-bounce" />
                </div>
                Analysing Request
              </motion.div>
            )}
          </AnimatePresence>
          <div ref={chatEndRef} />
        </div>
      </main>

      <footer className="p-8 md:p-14 bg-gradient-to-t from-[#050608] via-[#050608]/90 to-transparent shrink-0 relative z-30">
        <div className="max-w-4xl mx-auto">
          <div className="relative flex items-center gap-5">
            <button
              onClick={toggleRecording}
              className={`w-16 h-16 rounded-[28px] flex items-center justify-center transition-all shrink-0 border relative z-10 ${
                isRecording 
                  ? 'bg-red-500/90 text-white shadow-[0_0_40px_rgba(239,68,68,0.3)] border-red-500/50 active:scale-90 scale-110' 
                  : 'bg-white/5 text-white/30 hover:bg-white/10 border-white/10 hover:text-white hover:scale-105 active:scale-95'
              }`}
            >
              {isRecording ? <MicOff size={28} /> : <Mic size={28} />}
              {isRecording && (
                <div className="absolute -inset-2 bg-red-500/20 blur-xl rounded-full animate-pulse -z-10" />
              )}
            </button>
            <div className={`flex-1 flex items-center bg-white/5 border border-white/10 rounded-[34px] px-8 transition-all focus-within:border-indigo-500/50 focus-within:ring-[12px] focus-within:ring-indigo-500/5 backdrop-blur-3xl shadow-3xl`}>
              <input
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSend()}
                placeholder={isRecording ? "Calibrating voice frequency..." : "Type your command..."}
                className="w-full bg-transparent py-6 outline-none text-white text-[17px] placeholder-white/15 font-light"
              />
              <button 
                onClick={() => handleSend()} 
                disabled={!inputText.trim() || isLoading}
                className="text-indigo-400 disabled:text-white/5 p-3 hover:bg-white/10 rounded-2xl transition-all active:scale-90 ml-2"
              >
                <Send size={28} />
              </button>
            </div>
          </div>
          <div className="flex justify-between items-center mt-8 px-2">
            <p className="text-[10px] text-white/10 font-bold uppercase tracking-[0.4em]">
              Neural Engine X-1 • Multimodal Burmese OS
            </p>
            <div className="flex gap-4">
              <div className="w-1 h-1 rounded-full bg-white/5" />
              <div className="w-1 h-1 rounded-full bg-white/5" />
              <div className="w-1 h-1 rounded-full bg-white/5" />
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
