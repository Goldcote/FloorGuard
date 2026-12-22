// The front page, in the order a visitor asks: what is it and what would it do for my collection, show
// me, how do I do it, what do I get, how big is it, how does it work, how is it different, who can
// touch the money, and is it ready.
import { DemoScene, Hero } from "./Hero";
import { FairnessStory, Games } from "./Play";
import { Compare, Final, Powers, Questions, RealRoyalties, Sides, Steps } from "./Project";
import { Status } from "./Status";
import { Story } from "./Story";

export function Landing() {
  return (
    <div className="lp">
      <Hero />
      <DemoScene />
      <Steps />
      <Sides />
      <RealRoyalties />
      <Story />
      <Compare />
      <Powers />
      <Status />
      <Games />
      <FairnessStory />
      <Questions />
      <Final />
    </div>
  );
}
