"use client";

import { AddContentWorkbench } from "../../../components/AddContentWorkbench";

import { AddContentPageFrame } from "../../../components/AddContentWorkbenchSurface";

function AddContentPageBody() {
  return (
    <AddContentPageFrame>
      <AddContentWorkbench page />
    </AddContentPageFrame>
  );
}

export default function AddContentPage() {
  return <AddContentPageBody />;
}
