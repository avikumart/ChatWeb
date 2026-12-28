import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ChatPanel } from "../src/components/ChatPanel";
import { ExtensionModal } from "../src/components/ExtensionModal";
import { Navbar } from "../src/components/Navbar";
import { PageViewer } from "../src/components/PageViewer";
import type { ChatMessage, PageContext, SamplePage } from "../src/types";

const samplePage: PageContext = {
  url: "https://docs.example.com/api",
  title: "Acme Voice API",
  html: '<section data-chatweb-id="pricing"><h2>Pricing</h2><p>Free tier includes 10,000 requests.</p></section><script>alert(1)</script>',
  chunks: [
    {
      id: "pricing",
      heading: "Pricing",
      text: "Free tier includes 10,000 requests.",
      selector: '[data-chatweb-id="pricing"]',
    },
  ],
};

const samples: SamplePage[] = [
  {
    id: "api-docs",
    title: "Acme Voice API",
    category: "API Docs",
    page: samplePage,
  },
];

describe("Core UI components", () => {
  it("renders Navbar with live AI provider badge and action buttons", () => {
    const onToggleTheme = vi.fn();
    const onOpenExtension = vi.fn();
    const onOpenSettings = vi.fn();

    render(
      <Navbar
        health={{
          status: "ok",
          version: "1.0.0",
          aiProvider: "local",
          uptimeSec: 12,
          features: {
            voiceWs: true,
            urlFetch: true,
            extensionDownload: true,
          },
        }}
        healthLoading={false}
        theme="dark"
        onToggleTheme={onToggleTheme}
        onOpenExtension={onOpenExtension}
        onOpenSettings={onOpenSettings}
      />,
    );

    expect(screen.getByText("ChatWeb")).toBeInTheDocument();
    expect(screen.getByText("Local Grounded")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /install browser extension/i }),
    );
    expect(onOpenExtension).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /open settings/i }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole("button", { name: /switch to light theme/i }),
    );
    expect(onToggleTheme).toHaveBeenCalledTimes(1);
  });

  it("renders PageViewer with sanitized HTML and Clear Highlights control", () => {
    const onClearHighlights = vi.fn();

    render(
      <PageViewer
        mode="samples"
        onModeChange={vi.fn()}
        samples={samples}
        samplesLoading={false}
        selectedSampleId="api-docs"
        onSelectSample={vi.fn()}
        page={samplePage}
        pageLoading={false}
        error={null}
        onDismissError={vi.fn()}
        onExtractUrl={vi.fn()}
        onLoadPaste={vi.fn()}
        highlight={null}
        hasHighlights={true}
        onClearHighlights={onClearHighlights}
      />,
    );

    const preview = screen.getByTestId("sanitized-preview");
    expect(preview.innerHTML).toContain("Free tier includes 10,000 requests.");
    expect(preview.innerHTML).not.toContain("<script");
    expect(screen.getByText("1 chunk")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /clear highlights/i }));
    expect(onClearHighlights).toHaveBeenCalledTimes(1);
  });

  it("renders ChatPanel messages, clickable citations, action badges, and composer", () => {
    const onCitationClick = vi.fn();
    const onActionClick = vi.fn();
    const onSendMessage = vi.fn();

    const messages: ChatMessage[] = [
      {
        id: "m1",
        role: "user",
        content: "Scroll to pricing",
        createdAt: Date.now(),
        voiceMode: true,
      },
      {
        id: "m2",
        role: "assistant",
        content: "Free tier includes 10,000 requests per month.",
        createdAt: Date.now(),
        provider: "local",
        citations: [
          {
            chunkId: "pricing",
            heading: "Pricing",
            quote: "Free tier includes 10,000 requests.",
          },
        ],
        actions: [{ type: "scroll_to", label: "Scrolled to Pricing" }],
      },
    ];

    render(
      <ChatPanel
        messages={messages}
        suggestions={[]}
        transportMode="ws"
        isBusy={false}
        voiceState="idle"
        audioLevel={0}
        sttSupported={true}
        ttsSupported={true}
        isListening={false}
        isSpeaking={false}
        continuous={false}
        autoSpeak={false}
        liveTranscript=""
        voiceError={null}
        onSendMessage={onSendMessage}
        onStopStreaming={vi.fn()}
        onCitationClick={onCitationClick}
        onActionClick={onActionClick}
        onReadAloud={vi.fn()}
        onToggleListen={vi.fn()}
        onToggleContinuous={vi.fn()}
        onToggleAutoSpeak={vi.fn()}
        onStopSpeaking={vi.fn()}
        onDismissVoiceError={vi.fn()}
      />,
    );

    expect(screen.getByText("WS Live")).toBeInTheDocument();
    expect(screen.getByText("Voice")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Pricing" }));
    expect(onCitationClick).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Scrolled to Pricing" }));
    expect(onActionClick).toHaveBeenCalledTimes(1);

    const input = screen.getByRole("textbox", {
      name: /ask chatweb a question/i,
    });
    fireEvent.change(input, { target: { value: "Summarize this page" } });
    fireEvent.submit(input.closest("form")!);
    expect(onSendMessage).toHaveBeenCalledWith("Summarize this page", false);
  });

  it("renders ExtensionModal with download link, browsers, and Alt+Shift+V shortcut", () => {
    const onClose = vi.fn();
    render(
      <ExtensionModal
        open={true}
        downloadAvailable={true}
        onClose={onClose}
      />,
    );

    const download = screen.getByRole("link", {
      name: /download chatweb extension zip/i,
    });
    expect(download).toHaveAttribute("href", "/downloads/chatweb-extension.zip");
    expect(screen.getByText("Chrome")).toBeInTheDocument();
    expect(screen.getByText("Firefox")).toBeInTheDocument();
    expect(screen.getByText("Alt")).toBeInTheDocument();
    expect(screen.getByText("Shift")).toBeInTheDocument();
    expect(screen.getByText("V")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /close extension modal/i }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
