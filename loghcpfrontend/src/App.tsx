import { useState, useEffect, useRef, useCallback } from "react";
import { API_BASE_URL } from "./apiConfig";
console.log('API Base URL:', API_BASE_URL);

import { Layers, Lock, CheckCircle, User, Calendar, Clock, FileText, MessageSquare, Send, Terminal, Users, Tag, BookOpen, Package, Smile, Meh, Frown } from "lucide-react";
// Form State Schema Matching Backend
interface FormState {
  hcp_name: string;
  interaction_type: string;
  date: string;
  time: string;
  attendees: string[];
  topics: string[];
  materials: string[];
  samples: { name: string; quantity: number }[];
  sentiment: string;
  outcomes: string;
  follow_up: string;
  submitted: boolean;
}

const initialFormState: FormState = {
  hcp_name: "",
  interaction_type: "",
  date: "",
  time: "",
  attendees: [],
  topics: [],
  materials: [],
  samples: [],
  sentiment: "",
  outcomes: "",
  follow_up: "",
  submitted: false,
};

interface Message {
  role: "user" | "assistant";
  content: string;
}

export default function App() {
  // Global States
  const [formState, setFormState] = useState<FormState>(initialFormState);
  const [messages, setMessages] = useState<Message[]>([
    {
      role: "assistant",
      content: "Hello! I am your HCP Interaction Copilot. Tell me about your HCP meeting in natural language, and I will extract the details and fill out the form for you. E.g. 'Today I met Dr. Sarah Smith, we discussed Cardiology and I gave her Metformin.'"
    }
  ]);
  const [inputText, setInputText] = useState("");
  const [agentLogs, setAgentLogs] = useState<string[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false); // guard duplicate POST
  const [showLogs, setShowLogs] = useState(true);
  const [activeTab, setActiveTab] = useState<"copilot" | "history">("copilot");
  const [submittedList, setSubmittedList] = useState<FormState[]>([]);
  const [selectedInteraction, setSelectedInteraction] = useState<FormState | null>(null);

  const fetchInteractions = useCallback(async () => {
    try {
      // Cache-busting timestamp ensures browser never serves stale responses
      const ts = Date.now();
      const response = await fetch(`${API_BASE_URL}/api/interactions?_=${ts}`);
      const data = await response.json();
      if (data && Array.isArray(data.interactions)) {
        setSubmittedList(data.interactions);
      }
    } catch (e) {
      console.error("Error fetching submitted interactions", e);
    }
  }, []);

  // New helper to submit interaction data to backend for persistence
  const submitInteraction = async (payload: any) => {
    try {
      await fetch(`${API_BASE_URL}/api/interactions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
    } catch (e) {
      console.error("Error submitting interaction to backend", e);
    }
  };

  // Fetch on mount
  useEffect(() => {
    fetchInteractions();
  }, [fetchInteractions]);

  // Auto-refresh every time the user switches to the history tab
  useEffect(() => {
    if (activeTab === "history") {
      fetchInteractions();
    }
  }, [activeTab, fetchInteractions]);

  // References
  const messageEndRef = useRef<HTMLDivElement>(null);
  const logEndRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Auto-scroll chat and logs
  useEffect(() => {
    messageEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [agentLogs]);

  const handleStopExecution = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      setIsRunning(false);
      setAgentLogs(prev => [...prev, "System: Execution stopped by user request."]);
    }
  };

  // SSE Stream handler
  const handleSendMessage = async (text: string) => {
    if (!text.trim() || isRunning) return;

    const userMsg: Message = { role: "user", content: text };
    let currentFormState = formState;
    let currentHistory = [...messages, userMsg];

    if (formState.submitted) {
      currentFormState = initialFormState;
      setFormState(initialFormState);
      const initialGreeting: Message = {
        role: "assistant",
        content: "Hello! I am your HCP Interaction Copilot. Tell me about your HCP meeting in natural language, and I will extract the details and fill out the form for you. E.g. 'Today I met Dr. Sarah Smith, we discussed Cardiology and I gave her Metformin.'"
      };
      setMessages([initialGreeting, userMsg]);
      currentHistory = [initialGreeting, userMsg];
    } else {
      setMessages(prev => [...prev, userMsg]);
    }

    setInputText("");
    setIsRunning(true);
    setAgentLogs(["Connecting to LangGraph agent server..."]);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const response = await fetch(`${API_BASE_URL}/api/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: text,
          history: currentHistory,
          form_state: currentFormState
        }),
        signal: controller.signal
      });

      if (!response.body) {
        setAgentLogs(prev => [...prev, "Error: No response stream received from backend."]);
        setIsRunning(false);
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        // Save the last incomplete part
        buffer = parts.pop() || "";

        for (const part of parts) {
          const lines = part.split("\n");
          let eventType = "";
          let dataStr = "";

          for (const line of lines) {
            if (line.startsWith("event:")) {
              eventType = line.replace("event:", "").trim();
            } else if (line.startsWith("data:")) {
              dataStr = line.replace("data:", "").trim();
            }
          }

          if (eventType && dataStr) {
            if (eventType === "log") {
              setAgentLogs(prev => [...prev, dataStr]);
            } else if (eventType === "state") {
              try {
                const newState = JSON.parse(dataStr);
                setFormState(newState);
                if (newState.submitted) {
                  fetchInteractions();
                }
              } catch (e) {
                console.error("Error parsing form state from SSE", e);
              }
            } else if (eventType === "msg") {
              let textMsg = "";
              try {
                textMsg = JSON.parse(dataStr);
              } catch (e) {
                textMsg = dataStr;
              }
              
              // 1. Fallback regex parsing of <form state update="..."> tags
              const stateRegex = /<form state update=['"](.*?)['"]>/;
              const match = textMsg.match(stateRegex);
              if (match && match[1]) {
                try {
                  const jsonStr = match[1].replace(/'/g, '"');
                  const parsedState = JSON.parse(jsonStr);
                  setFormState(prev => ({ ...prev, ...parsedState }));
                } catch (e) {
                  console.error("Error parsing fallback form state update", e);
                }
              }

              // 2. Fallback regex parsing of <form submitted="true"> tags
              let isSubmitted = false;
              if (
                textMsg.includes('<form submitted="true">') || 
                textMsg.includes("<form submitted='true'>") || 
                textMsg.includes('<form submitted=\\"true\\">')
              ) {
                setFormState(prev => {
                  const newState = { ...prev, submitted: true };
                  // Persist the submitted interaction to backend (only once)
                  if (!hasSubmitted) {
                    submitInteraction(newState);
                    setHasSubmitted(true);
                  }
                  return newState;
                });
                isSubmitted = true;
                fetchInteractions();
              }

              // 3. Strip out the XML tags so they are not visible in the chat bubble for the user
              let cleanMsg = textMsg
                .replace(/<form[^>]*>/gi, "")
                .replace(/<\/form>/gi, "")
                .trim();

              if (!cleanMsg) {
                if (isSubmitted || textMsg.includes("submitted") || textMsg.includes("true")) {
                  cleanMsg = "The HCP interaction has been successfully validated and submitted.";
                } else {
                  cleanMsg = "I have successfully processed your request.";
                }
              }

              setMessages(prev => [...prev, { role: "assistant", content: cleanMsg }]);
            }
          }
        }
      }
    } catch (error) {
      console.error("SSE Error:", error);
      setAgentLogs(prev => [...prev, "Network Error: Unable to communicate with the FastAPI backend."]);
    } finally {
      setIsRunning(false);
    }
  };

  const handleQuickPrompt = (prompt: string) => {
    if (isRunning) return;
    handleSendMessage(prompt);
  };

  return (
    <>
    <div className="h-screen w-screen flex flex-row overflow-hidden bg-slate-950 text-slate-100 font-sans">
      
      {/* LEFT PANEL: Log HCP Interaction Form */}
      <div className="w-[53%] h-full flex flex-col border-r border-slate-800 bg-slate-900/40 relative overflow-hidden">
        
        {/* Read-Only Lock Indicator overlay */}
        <div className="absolute top-4 right-4 z-10 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs font-medium pulse-glow pointer-events-none select-none">
          <Lock className="w-3.5 h-3.5" />
          <span>Locked: Controlled by Agent Console</span>
        </div>

        {/* Header */}
        <div className="p-6 border-b border-slate-800/80 bg-slate-900/30 flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
              <Layers className="w-5 h-5 text-brand-500" />
              Log HCP Interaction
            </h1>
            <p className="text-xs text-slate-400 mt-1">
              Structured database payload synchronized with LLM actions.
            </p>
          </div>
          {formState.submitted && (
            <span className="flex items-center gap-1 text-xs text-emerald-400 font-semibold bg-emerald-500/10 px-2.5 py-1 rounded-full border border-emerald-500/20">
              <CheckCircle className="w-3.5 h-3.5" />
              Saved Successfully
            </span>
          )}
        </div>

        {/* Form Container (Read-Only) */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6 select-none relative">
          
          {/* Section 1: Interaction Details */}
          <div className="glass-panel rounded-xl p-5 space-y-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-brand-400 flex items-center gap-1.5 border-b border-slate-800/60 pb-2">
              <User className="w-3.5 h-3.5" />
              1. Interaction Details
            </h2>
            
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1.5">HCP Name (Doctor Search)</label>
                <div className="relative">
                  <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-slate-400">
                    <User className="w-4 h-4" />
                  </span>
                  <input
                    type="text"
                    value={formState.hcp_name}
                    placeholder="Search doctor..."
                    className="w-full glass-input rounded-lg pl-9 pr-3 py-2 text-sm text-white focus:outline-none pointer-events-none cursor-not-allowed"
                    readOnly
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1.5">Interaction Type</label>
                <select
                  value={formState.interaction_type}
                  className="w-full glass-input rounded-lg px-3 py-2 text-sm text-white focus:outline-none appearance-none pointer-events-none cursor-not-allowed"
                  disabled
                >
                  <option value="">Select Type...</option>
                  <option value="Meeting">Meeting</option>
                  <option value="Call">Call</option>
                  <option value="Email">Email</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1.5">Date</label>
                <div className="relative">
                  <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-slate-400">
                    <Calendar className="w-4 h-4" />
                  </span>
                  <input
                    type="text"
                    value={formState.date}
                    placeholder="YYYY-MM-DD"
                    className="w-full glass-input rounded-lg pl-9 pr-3 py-2 text-sm text-white focus:outline-none pointer-events-none cursor-not-allowed"
                    readOnly
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1.5">Time</label>
                <div className="relative">
                  <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-slate-400">
                    <Clock className="w-4 h-4" />
                  </span>
                  <input
                    type="text"
                    value={formState.time}
                    placeholder="HH:MM"
                    className="w-full glass-input rounded-lg pl-9 pr-3 py-2 text-sm text-white focus:outline-none pointer-events-none cursor-not-allowed"
                    readOnly
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Section 2: Attendees & Topics */}
          <div className="grid grid-cols-2 gap-4">
            <div className="glass-panel rounded-xl p-5 space-y-3">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-brand-400 flex items-center gap-1.5 border-b border-slate-800/60 pb-2">
                <Users className="w-3.5 h-3.5" />
                2. Attendees
              </h2>
              <div className="flex flex-wrap gap-2 min-h-[40px] p-2 rounded-lg bg-slate-900/30 border border-slate-800/50">
                {formState.attendees.length > 0 ? (
                  formState.attendees.map((attendee, index) => (
                    <span key={index} className="text-xs font-medium px-2.5 py-1 rounded-full bg-slate-800 text-slate-200 border border-slate-700/60 flex items-center gap-1">
                      <User className="w-3 h-3 text-slate-400" />
                      {attendee}
                    </span>
                  ))
                ) : (
                  <span className="text-xs text-slate-500 italic p-1">No attendees added...</span>
                )}
              </div>
            </div>

            <div className="glass-panel rounded-xl p-5 space-y-3">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-brand-400 flex items-center gap-1.5 border-b border-slate-800/60 pb-2">
                <Tag className="w-3.5 h-3.5" />
                3. Topics Discussed
              </h2>
              <div className="flex flex-wrap gap-2 min-h-[40px] p-2 rounded-lg bg-slate-900/30 border border-slate-800/50">
                {formState.topics.length > 0 ? (
                  formState.topics.map((topic, index) => (
                    <span key={index} className="text-xs font-medium px-2.5 py-1 rounded-full bg-brand-500/10 text-brand-300 border border-brand-500/20">
                      #{topic}
                    </span>
                  ))
                ) : (
                  <span className="text-xs text-slate-500 italic p-1">No topics listed...</span>
                )}
              </div>
            </div>
          </div>

          {/* Section 3: Materials & Samples */}
          <div className="glass-panel rounded-xl p-5 space-y-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-brand-400 flex items-center gap-1.5 border-b border-slate-800/60 pb-2">
              <Package className="w-3.5 h-3.5" />
              4. Shared Materials & Distributed Samples
            </h2>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1.5 flex items-center gap-1">
                  <BookOpen className="w-3.5 h-3.5 text-slate-500" />
                  Materials Shared
                </label>
                <div className="space-y-2 min-h-[80px] p-2.5 rounded-lg bg-slate-900/30 border border-slate-800/50">
                  {formState.materials.length > 0 ? (
                    formState.materials.map((material, index) => (
                      <div key={index} className="text-xs py-1 px-2 bg-slate-800/80 rounded border border-slate-700/40 text-slate-200">
                        {material}
                      </div>
                    ))
                  ) : (
                    <span className="text-xs text-slate-500 italic">No materials selected...</span>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1.5 flex items-center gap-1">
                  <Package className="w-3.5 h-3.5 text-slate-500" />
                  Samples Distributed
                </label>
                <div className="space-y-2 min-h-[80px] p-2.5 rounded-lg bg-slate-900/30 border border-slate-800/50">
                  {formState.samples.length > 0 ? (
                    formState.samples.map((sample, index) => (
                      <div key={index} className="flex justify-between items-center text-xs py-1 px-2 bg-slate-800/80 rounded border border-slate-700/40 text-slate-200">
                        <span>{sample.name}</span>
                        <span className="font-semibold text-brand-400">Qty: {sample.quantity}</span>
                      </div>
                    ))
                  ) : (
                    <span className="text-xs text-slate-500 italic">No samples distributed...</span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Section 4: Sentiment */}
          <div className="glass-panel rounded-xl p-5 space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-brand-400 flex items-center gap-1.5 border-b border-slate-800/60 pb-2">
              <Smile className="w-3.5 h-3.5" />
              5. Observed HCP Sentiment
            </h2>

            <div className="flex gap-4 pointer-events-none cursor-not-allowed">
              <div className={`flex-1 flex items-center justify-center gap-2 py-3 rounded-lg border text-sm font-medium transition-all ${
                formState.sentiment === "Positive"
                  ? "bg-emerald-500/10 border-emerald-500/40 text-emerald-400"
                  : "bg-slate-900/20 border-slate-800/50 text-slate-500"
              }`}>
                <Smile className="w-4 h-4" />
                Positive
              </div>

              <div className={`flex-1 flex items-center justify-center gap-2 py-3 rounded-lg border text-sm font-medium transition-all ${
                formState.sentiment === "Neutral"
                  ? "bg-amber-500/10 border-amber-500/40 text-amber-400"
                  : "bg-slate-900/20 border-slate-800/50 text-slate-500"
              }`}>
                <Meh className="w-4 h-4" />
                Neutral
              </div>

              <div className={`flex-1 flex items-center justify-center gap-2 py-3 rounded-lg border text-sm font-medium transition-all ${
                formState.sentiment === "Negative"
                  ? "bg-rose-500/10 border-rose-500/40 text-rose-400"
                  : "bg-slate-900/20 border-slate-800/50 text-slate-500"
              }`}>
                <Frown className="w-4 h-4" />
                Negative
              </div>
            </div>
          </div>

          {/* Section 5: Text Outcomes & Follow-up */}
          <div className="glass-panel rounded-xl p-5 space-y-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-brand-400 flex items-center gap-1.5 border-b border-slate-800/60 pb-2">
              <FileText className="w-3.5 h-3.5" />
              6. Outcomes & Follow-up Actions
            </h2>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1.5">Outcomes Discussed</label>
                <textarea
                  value={formState.outcomes}
                  placeholder="Key discussion results and outcomes..."
                  rows={2}
                  className="w-full glass-input rounded-lg px-3 py-2 text-sm text-white focus:outline-none resize-none pointer-events-none cursor-not-allowed"
                  readOnly
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1.5">Follow-up Actions</label>
                <textarea
                  value={formState.follow_up}
                  placeholder="Actions to take after this meeting..."
                  rows={2}
                  className="w-full glass-input rounded-lg px-3 py-2 text-sm text-white focus:outline-none resize-none pointer-events-none cursor-not-allowed"
                  readOnly
                />
              </div>
            </div>
          </div>
        </div>

      </div>

      {/* RIGHT PANEL: AI Assistant */}
      <div className="w-[47%] h-full flex flex-col bg-slate-950">
        
        {/* Header */}
        <div className="p-6 border-b border-slate-800 bg-slate-900/20 flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="p-1.5 bg-brand-500/10 rounded-lg border border-brand-500/20">
                <MessageSquare className="w-5 h-5 text-brand-400" />
              </div>
              <div>
                <h1 className="text-md font-bold text-white tracking-wide">HCP Copilot Console</h1>
                <p className="text-[10px] text-brand-300 font-medium">LangGraph Orchestrated Agents</p>
              </div>
            </div>
            <button
              onClick={() => setShowLogs(!showLogs)}
              className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded bg-slate-900 border border-slate-800 hover:bg-slate-850 hover:text-white transition-colors"
            >
              <Terminal className="w-3 h-3 text-brand-400" />
              {showLogs ? "Hide Trace" : "Show Trace"}
            </button>
          </div>
          
          {/* Tabs bar */}
          <div className="flex bg-slate-900/60 p-1 rounded-lg border border-slate-800/80">
            <button
              onClick={() => setActiveTab("copilot")}
              className={`flex-1 text-center py-1.5 text-xs font-semibold rounded-md transition-all cursor-pointer ${
                activeTab === "copilot"
                  ? "bg-brand-500 text-white shadow-md shadow-brand-500/10"
                  : "text-slate-400 hover:text-slate-200 hover:bg-slate-850/40"
              }`}
            >
              Copilot Console
            </button>
            <button
              onClick={() => {
                setActiveTab("history");
                fetchInteractions();
              }}
              className={`flex-1 text-center py-1.5 text-xs font-semibold rounded-md transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                activeTab === "history"
                  ? "bg-brand-500 text-white shadow-md shadow-brand-500/10"
                  : "text-slate-400 hover:text-slate-200 hover:bg-slate-850/40"
              }`}
            >
              <span>Logged Interactions</span>
              {submittedList.length > 0 && (
                <span className="bg-slate-950/60 text-slate-300 text-[10px] px-1.5 py-0.5 rounded-full font-bold animate-fade-in">
                  {submittedList.length}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Agent Thought Logs (SSE Streams) */}
        {showLogs && (
          <div className="h-40 border-b border-slate-850/80 bg-slate-950 flex flex-col overflow-hidden">
            <div className="px-4 py-2 border-b border-slate-900/60 bg-slate-900/20 flex items-center justify-between text-[10px] text-slate-500 font-mono">
              <span className="flex items-center gap-1.5">
                <Terminal className="w-3 h-3 text-slate-500" />
                Live Agent Execution Trace
              </span>
              {isRunning && <span className="text-brand-400 font-semibold animate-pulse">EXECUTING...</span>}
            </div>
            <div className="flex-1 overflow-y-auto p-4 font-mono text-[10px] text-slate-300 space-y-1.5 bg-slate-900/10">
              {agentLogs.length === 0 ? (
                <span className="text-slate-600 italic">No agent logs. Start by typing a command below...</span>
              ) : (
                agentLogs.map((log, index) => {
                  let colorClass = "text-slate-400";
                  if (log.startsWith("System:")) colorClass = "text-slate-500";
                  else if (log.startsWith("Success:")) colorClass = "text-emerald-400 font-medium";
                  else if (log.startsWith("Error:")) colorClass = "text-rose-400 font-medium";
                  else if (log.startsWith("Inventory:")) colorClass = "text-indigo-400";
                  return (
                    <div key={index} className={`${colorClass} leading-relaxed`}>
                      &gt; {log}
                    </div>
                  );
                })
              )}
              <div ref={logEndRef} />
            </div>
          </div>
        )}

        {activeTab === "history" ? (
          <div className="flex-1 overflow-y-auto p-6 space-y-4 bg-slate-950 animate-fade-in pointer-events-auto">
            <div className="flex items-center justify-between border-b border-slate-900 pb-3">
              <h2 className="text-sm font-semibold text-white">Submitted Interaction Records</h2>
              <button 
                onClick={fetchInteractions}
                className="text-[10px] text-brand-400 hover:underline cursor-pointer"
              >
                Refresh List
              </button>
            </div>
            {submittedList.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 text-center space-y-3">
                <div className="w-12 h-12 rounded-full bg-slate-900 border border-slate-800/80 flex items-center justify-center text-slate-500">
                  <CheckCircle className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <h4 className="text-sm font-semibold text-slate-300">No Interactions Found</h4>
                  <p className="text-xs text-slate-500 max-w-xs">
                    Submitted HCP forms will be saved and displayed here. Use the active Copilot tab to submit your first interaction.
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {submittedList.map((item, index) => (
                  <div 
                    key={index}
                    onClick={() => setSelectedInteraction(item)}
                    className="glass-panel hover:bg-slate-900/60 border border-slate-900 hover:border-slate-800 p-4 rounded-xl cursor-pointer transition-all flex flex-col gap-2.5 active:scale-[0.99] group pointer-events-auto"
                  >
                    <div className="flex justify-between items-start">
                      <div>
                        <h4 className="text-sm font-bold text-white group-hover:text-brand-400 transition-colors">
                          {item.hcp_name || "Unknown Doctor"}
                        </h4>
                        <span className="text-[10px] text-slate-400 mt-0.5 block">
                          {item.date || "No date"}{item.time ? ` at ${item.time}` : ""}
                        </span>
                      </div>
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                        item.interaction_type === "Meeting" ? "bg-indigo-500/10 border-indigo-500/20 text-indigo-400" :
                        item.interaction_type === "Call" ? "bg-sky-500/10 border-sky-500/20 text-sky-400" :
                        item.interaction_type === "Email" ? "bg-teal-500/10 border-teal-500/20 text-teal-400" :
                        "bg-slate-800/60 border-slate-700/40 text-slate-400"
                      }`}>
                        {item.interaction_type || "Unknown"}
                      </span>
                    </div>

                    {/* Topics chips */}
                    {Array.isArray(item.topics) && item.topics.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {item.topics.map((t: string, idx: number) => (
                          <span key={idx} className="text-[9px] bg-slate-900 border border-slate-800 px-1.5 py-0.5 rounded text-slate-400">
                            #{t}
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="flex justify-between items-center text-[10px] border-t border-slate-900/60 pt-2 mt-0.5 text-slate-400">
                      <div className="flex items-center gap-3">
                        <span>Sentiment: <strong className={
                          item.sentiment === "Positive" ? "text-emerald-400" :
                          item.sentiment === "Neutral" ? "text-amber-400" :
                          item.sentiment === "Negative" ? "text-rose-400" : "text-slate-400"
                        }>{item.sentiment || "N/A"}</strong></span>
                        {Array.isArray(item.attendees) && item.attendees.length > 0 && (
                          <span>{item.attendees.length} attendee{item.attendees.length > 1 ? "s" : ""}</span>
                        )}
                        {Array.isArray(item.samples) && item.samples.length > 0 && (
                          <span>{item.samples.length} sample{item.samples.length > 1 ? "s" : ""}</span>
                        )}
                      </div>
                      <span className="text-brand-400 text-[9px] font-medium group-hover:underline">Inspect →</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Conversational Feed */}
            <div className="flex-1 overflow-y-auto p-6 space-y-4 bg-slate-950">
              {messages.map((msg, index) => (
                <div
                  key={index}
                  className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"} slide-up`}
                >
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm shadow-md leading-relaxed ${
                      msg.role === "user"
                        ? "bg-gradient-to-tr from-brand-600 to-brand-500 text-white rounded-br-none"
                        : "glass-panel text-slate-200 rounded-bl-none"
                    }`}
                  >
                    {msg.content}
                  </div>
                </div>
              ))}
              {isRunning && (
                <div className="flex justify-start">
                  <div className="glass-panel text-slate-400 rounded-2xl rounded-bl-none px-4 py-3 text-sm flex items-center gap-2">
                    <span className="w-1.5 h-1.5 rounded-full bg-brand-400 animate-bounce [animation-delay:-0.3s]"></span>
                    <span className="w-1.5 h-1.5 rounded-full bg-brand-400 animate-bounce [animation-delay:-0.15s]"></span>
                    <span className="w-1.5 h-1.5 rounded-full bg-brand-400 animate-bounce"></span>
                  </div>
                </div>
              )}
              {isRunning && (
                <div className="flex justify-center my-3 animate-bounce">
                  <button
                    type="button"
                    onClick={handleStopExecution}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-400 text-xs font-semibold shadow-lg transition-all active:scale-95 cursor-pointer pointer-events-auto"
                  >
                    <span className="w-2 h-2 bg-rose-500 rounded-sm" />
                    <span>Stop Execution</span>
                  </button>
                </div>
              )}
              <div ref={messageEndRef} />
            </div>

            {/* Quick Suggestion Prompts */}
            <div className="px-6 py-2 border-t border-slate-900 bg-slate-950 flex flex-wrap gap-1.5">
              <button
                onClick={() => handleQuickPrompt("Validate and submit this interaction")}
                className="text-[10px] bg-emerald-950/20 border border-emerald-900/30 text-emerald-400 px-2 py-1 rounded hover:bg-emerald-900/30 transition-colors cursor-pointer"
                disabled={isRunning}
              >
                🚀 Submit Form
              </button>
              <button
                onClick={() => {
                  setFormState(initialFormState);
                  setMessages([{
                    role: "assistant",
                    content: "Form cleared. Tell me about your next HCP interaction and I'll fill in the details."
                  }]);
                  setAgentLogs([]);
                }}
                className="text-[10px] bg-slate-900 border border-slate-700 text-slate-400 px-2 py-1 rounded hover:bg-slate-800 hover:text-white transition-colors cursor-pointer"
                disabled={isRunning}
              >
                ✕ Clear Interaction
              </button>
            </div>

            {/* Input Bar */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendMessage(inputText);
              }}
              className="p-6 border-t border-slate-900 bg-slate-900/10 flex gap-2 items-center"
            >
              <input
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                placeholder={isRunning ? "Assistant is thinking..." : "Instruct the assistant (e.g. 'Set date to today')..."}
                className="flex-1 glass-input rounded-xl px-4 py-3 text-sm text-white focus:outline-none"
                disabled={isRunning}
              />
              {isRunning ? (
                <button
                  type="button"
                  onClick={handleStopExecution}
                  className="p-3 bg-rose-600 hover:bg-rose-700 text-white rounded-xl shadow-lg transition-colors flex items-center justify-center animate-pulse cursor-pointer"
                >
                  <div className="w-4 h-4 bg-white rounded-sm" />
                  <span className="sr-only">Stop</span>
                </button>
              ) : (
                <button
                  type="submit"
                  className="p-3 bg-brand-500 hover:bg-brand-600 text-white rounded-xl shadow-lg transition-colors flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed"
                  disabled={!inputText.trim()}
                >
                  <Send className="w-4 h-4" />
                  <span className="sr-only">A Log</span>
                </button>
              )}
            </form>
          </>
        )}
      </div>

    </div>

    {/* ── Interaction Detail Modal ───────────────────────────── */}
    {selectedInteraction && (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4"
        onClick={() => setSelectedInteraction(null)}
      >
        {/* Backdrop */}
        <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm" />

        {/* Modal card */}
        <div
          className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl shadow-black/60 flex flex-col animate-fade-in"
          onClick={e => e.stopPropagation()}
        >
          {/* Header */}
          <div className="p-5 border-b border-slate-800 flex items-start justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold text-white leading-tight">
                {selectedInteraction.hcp_name || "Unknown Doctor"}
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                {selectedInteraction.date || "No date"}
                {selectedInteraction.time ? ` · ${selectedInteraction.time}` : ""}
                {selectedInteraction.interaction_type ? ` · ${selectedInteraction.interaction_type}` : ""}
              </p>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              <span className={`text-[11px] font-semibold px-2.5 py-1 rounded-full border ${
                selectedInteraction.sentiment === "Positive" ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400" :
                selectedInteraction.sentiment === "Neutral"  ? "bg-amber-500/10  border-amber-500/30  text-amber-400"  :
                selectedInteraction.sentiment === "Negative" ? "bg-rose-500/10   border-rose-500/30   text-rose-400"   :
                "bg-slate-800/60 border-slate-700/40 text-slate-400"
              }`}>
                {selectedInteraction.sentiment || "No Sentiment"}
              </span>
              <button
                onClick={() => setSelectedInteraction(null)}
                className="text-slate-500 hover:text-white transition-colors text-lg leading-none cursor-pointer"
              >✕</button>
            </div>
          </div>

          {/* Body */}
          <div className="p-5 space-y-5">

            {/* Attendees */}
            {Array.isArray(selectedInteraction.attendees) && selectedInteraction.attendees.length > 0 && (
              <div>
                <h3 className="text-[10px] uppercase tracking-widest text-brand-400 font-semibold mb-2">Attendees</h3>
                <div className="flex flex-wrap gap-1.5">
                  {selectedInteraction.attendees.map((a, i) => (
                    <span key={i} className="text-xs bg-slate-800 border border-slate-700/60 text-slate-300 px-2.5 py-1 rounded-full">{a}</span>
                  ))}
                </div>
              </div>
            )}

            {/* Topics */}
            {Array.isArray(selectedInteraction.topics) && selectedInteraction.topics.length > 0 && (
              <div>
                <h3 className="text-[10px] uppercase tracking-widest text-brand-400 font-semibold mb-2">Topics Discussed</h3>
                <div className="flex flex-wrap gap-1.5">
                  {selectedInteraction.topics.map((t, i) => (
                    <span key={i} className="text-xs bg-slate-800 border border-slate-700/60 text-slate-300 px-2.5 py-1 rounded-full">#{t}</span>
                  ))}
                </div>
              </div>
            )}

            {/* Materials */}
            {Array.isArray(selectedInteraction.materials) && selectedInteraction.materials.length > 0 && (
              <div>
                <h3 className="text-[10px] uppercase tracking-widest text-brand-400 font-semibold mb-2">Materials Shared</h3>
                <div className="space-y-1">
                  {selectedInteraction.materials.map((m, i) => (
                    <div key={i} className="flex items-center gap-2 text-xs text-slate-300">
                      <span className="w-1.5 h-1.5 rounded-full bg-brand-500 flex-shrink-0" />
                      {m}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Samples */}
            {Array.isArray(selectedInteraction.samples) && selectedInteraction.samples.length > 0 && (
              <div>
                <h3 className="text-[10px] uppercase tracking-widest text-brand-400 font-semibold mb-2">Samples Distributed</h3>
                <div className="space-y-1.5">
                  {selectedInteraction.samples.map((s, i) => (
                    <div key={i} className="flex items-center justify-between text-xs bg-slate-800/60 border border-slate-800 rounded-lg px-3 py-1.5">
                      <span className="text-slate-200">{s.name}</span>
                      <span className="text-brand-400 font-semibold">Qty: {s.quantity}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Outcomes */}
            {selectedInteraction.outcomes && (
              <div>
                <h3 className="text-[10px] uppercase tracking-widest text-brand-400 font-semibold mb-2">Outcomes Discussed</h3>
                <p className="text-xs text-slate-300 leading-relaxed bg-slate-800/40 border border-slate-800 rounded-lg p-3">
                  {selectedInteraction.outcomes}
                </p>
              </div>
            )}

            {/* Follow-up */}
            {selectedInteraction.follow_up && (
              <div>
                <h3 className="text-[10px] uppercase tracking-widest text-brand-400 font-semibold mb-2">Follow-up Actions</h3>
                <p className="text-xs text-slate-300 leading-relaxed bg-slate-800/40 border border-slate-800 rounded-lg p-3">
                  {selectedInteraction.follow_up}
                </p>
              </div>
            )}

            {/* Empty state */}
            {!selectedInteraction.attendees?.length &&
             !selectedInteraction.topics?.length &&
             !selectedInteraction.materials?.length &&
             !selectedInteraction.samples?.length &&
             !selectedInteraction.outcomes &&
             !selectedInteraction.follow_up && (
              <p className="text-xs text-slate-500 italic text-center py-4">No additional details recorded for this interaction.</p>
            )}
          </div>

          {/* Footer */}
          <div className="p-4 border-t border-slate-800 flex items-center justify-between gap-3">
            <span className="text-[10px] text-slate-500 flex items-center gap-1">
              <CheckCircle className="w-3 h-3 text-emerald-500" />
              Saved successfully
            </span>
            <button
              onClick={() => setSelectedInteraction(null)}
              className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-brand-500 hover:bg-brand-600 text-white transition-colors cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  );
}
