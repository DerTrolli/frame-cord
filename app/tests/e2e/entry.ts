import * as hv from "frame/headsetView";
import * as hw from "frame/hwStream";
import * as sources from "frame/sources";
import * as ss from "frame/streamStats";
(window as any).hw = hw;
(window as any).ss = ss;
(window as any).hv = hv;
(window as any).sources = sources;
