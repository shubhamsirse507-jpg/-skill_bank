import CrystalizedBall from "./components/CrystalizedBall"

export function App() {
  return (
    <div style={{ width: "100%", height: "600px", position: "relative", background: "#06181a" }}>
      <CrystalizedBall
        preset="plasma"
        color="#a7dbd5"
        size={0.7}
        crackle={0.85}
        fill={0.5}
        interactive
        hoverStrength={0.6}
        strands={7}
        sparks={0.9}
        depth={0.85}
        dustSpeed={2}
      />
    </div>
  )
}

export default App
