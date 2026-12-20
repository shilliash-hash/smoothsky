import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Download, Image as ImageIcon, Share2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { flightCardImagePath, flightCardPageUrl, shareErrorMessage, type MyFlightShare } from "@/lib/flight-card";
import { createFlightShare, myFlightShareQuery, revokeFlightShare } from "@/lib/flight-share";

/** CR-87: "Share flight card" block in the Flight Debrief. The pilot who flew decides what the public card shows; no earnings are ever on it. */
export function ShareFlightCard({ flightId }: { flightId: string }) {
  const qc = useQueryClient();
  const { data: existing, isPending } = useQuery(myFlightShareQuery(flightId));
  const [callsign, setCallsign] = useState(true);
  const [details, setDetails] = useState(true);
  useEffect(() => { if (existing) { setCallsign(existing.show_callsign); setDetails(existing.show_details); } }, [existing]);
  const key = myFlightShareQuery(flightId).queryKey;
  const create = useMutation({
    mutationFn: () => createFlightShare(flightId, { showCallsign: callsign, showDetails: details, showTouchdown: existing ? existing.show_touchdown : null }),
    onSuccess: (share: MyFlightShare) => { qc.setQueryData(key, share); toast.success(existing ? "Flight card updated" : "Flight card created"); },
    onError: (e: Error) => toast.error(shareErrorMessage(e.message)),
  });
  const revoke = useMutation({
    mutationFn: () => revokeFlightShare(existing!.slug),
    onSuccess: () => { qc.setQueryData(key, null); toast.success("Flight card withdrawn. The link no longer works."); },
    onError: () => toast.error("Could not withdraw the card. Try again."),
  });
  const link = existing ? flightCardPageUrl(existing.slug) : "";
  const imgPath = existing ? flightCardImagePath(existing.slug, existing.v) : "";
  const changed = !!existing && (existing.show_callsign !== callsign || existing.show_details !== details);
  const copyLink = async () => { await navigator.clipboard.writeText(link); toast.success("Link copied. Paste it on Discord or Reddit and the card unfolds."); };
  const blob = async () => { const r = await fetch(imgPath); if (!r.ok) throw new Error("image"); return r.blob(); };
  const copyImage = async () => {
    try { await navigator.clipboard.write([new ClipboardItem({ "image/png": await blob() })]); toast.success("Image copied"); }
    catch { toast.error("Your browser can't copy images here. Use Download PNG."); }
  };
  const download = async () => {
    try { const url = URL.createObjectURL(await blob()); const a = document.createElement("a"); a.href = url; a.download = `smoothsky-flight-${existing!.slug}.png`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000); }
    catch { toast.error("Could not download the image. Try again."); }
  };
  const nativeShare = async () => { try { await navigator.share({ title: "My SmoothSky flight", url: link }); } catch { /* cancelled */ } };

  return <div className="border-t border-border pt-4">
    <p className="text-xs uppercase text-muted-foreground">Share this flight</p>
    <p className="mt-1 text-xs text-muted-foreground">Creates a public card with a link you can paste on Discord, Reddit or anywhere. It never shows money. You choose what else it shows and can withdraw it at any time.</p>
    <div className="mt-3 grid gap-3 sm:grid-cols-2">
      <div className="flex items-center justify-between gap-3"><Label htmlFor={`sc-${flightId}`} className="text-sm">Show my callsign</Label><Switch id={`sc-${flightId}`} checked={callsign} onCheckedChange={setCallsign} /></div>
      <div className="flex items-center justify-between gap-3"><Label htmlFor={`sd-${flightId}`} className="text-sm">Show flight details <span className="text-xs text-muted-foreground">(airline, flight no., registration, mission, weather)</span></Label><Switch id={`sd-${flightId}`} checked={details} onCheckedChange={setDetails} /></div>
    </div>
    <div className="mt-3 flex flex-wrap gap-2">
      {(!existing || changed) && <Button size="sm" onClick={() => create.mutate()} disabled={create.isPending || isPending}><ImageIcon className="h-4 w-4" />{existing ? "Update card" : "Create flight card"}</Button>}
      {existing && <>
        <Button size="sm" variant="outline" onClick={copyLink}><Copy className="h-4 w-4" />Copy link</Button>
        <Button size="sm" variant="outline" onClick={copyImage}><ImageIcon className="h-4 w-4" />Copy image</Button>
        <Button size="sm" variant="outline" onClick={download}><Download className="h-4 w-4" />Download PNG</Button>
        {typeof navigator !== "undefined" && "share" in navigator && <Button size="sm" variant="outline" onClick={nativeShare}><Share2 className="h-4 w-4" />Share…</Button>}
        <Button size="sm" variant="ghost" onClick={() => revoke.mutate()} disabled={revoke.isPending}><Undo2 className="h-4 w-4" />Unshare</Button>
      </>}
    </div>
    {existing && !changed && <>
      <img key={`${existing.slug}-${existing.v}`} src={imgPath} alt="Flight card preview" width={1200} height={630} className="mt-3 w-full rounded-md border border-border bg-card" loading="lazy" />
      <p className="mt-2 break-all text-xs text-muted-foreground">{link}</p>
    </>}
  </div>;
}
